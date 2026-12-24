import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  handleHealth,
  handleComposite,
  handleTimeseries,
  handleDownloadGeoTiff,
  handlePondAnalyze,
} from './server/planetaryComputer.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from './server/firebaseAuth.ts';
import { createDailyAiQuotaLimiter, createSlidingWindowLimiter } from './server/rateLimit.ts';
import { MAX_GEOTIFF_BYTES } from './server/validation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const isProduction = process.env.NODE_ENV === 'production';

function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const rawList = [
    process.env.ALLOWED_ORIGINS || '',
    process.env.APP_URL || '',
    ...(isProduction ? [] : ['http://localhost:3000', 'http://127.0.0.1:3000']),
  ].join(',');
  for (const item of rawList.split(',')) {
    const trimmed = item.trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // ignore invalid origin strings
    }
  }
  return origins;
}

const allowedOrigins = getAllowedOrigins();

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin) {
      let originAllowed = allowedOrigins.has(origin);
      try {
        const reqHost = req.headers.host;
        if (!originAllowed && reqHost && new URL(origin).host === reqHost) {
          originAllowed = true;
        }
      } catch {
        // ignore malformed origin
      }

      if (!originAllowed) {
        res.status(403).json({ success: false, error: 'Cross-origin request denied.' });
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
  }

  next();
});

// Lightweight gzip compression for JSON API payloads (> 1.5KB) to cut network transfer latency
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip') || req.path.startsWith('/api/download/')) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = (body: unknown) => {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(body);
    } catch {
      return origJson(body);
    }
    if (typeof serialized !== 'string' || serialized.length < 1536) {
      return origJson(body);
    }
    zlib.gzip(serialized, (err, compressed) => {
      if (res.headersSent || res.writableEnded) return;
      if (err) {
        origJson(body);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
    return res;
  };
  next();
});

function getPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (!Number.isNaN(p) && p > 0) return p;
    } else if (args[i].startsWith('--port=')) {
      const p = Number(args[i].split('=')[1]);
      if (!Number.isNaN(p) && p > 0) return p;
    }
  }
  if (isProduction && process.env.PORT) {
    return Number(process.env.PORT) || 3000;
  }
  return 3000;
}

const PORT = getPort();

app.use(express.json({ limit: '2mb' }));

const apiLimiter = createSlidingWindowLimiter({
  name: 'api-general',
  windowMs: 60_000,
  maxRequests: 120,
  message: 'API rate limit exceeded (120 requests/minute). Please retry shortly.',
});

const geoLimiter = createSlidingWindowLimiter({
  name: 'api-geospatial',
  windowMs: 60_000,
  maxRequests: 45,
  message: 'Satellite analysis rate limit exceeded (45 requests/minute). Please retry shortly.',
});

const aiLimiter = createSlidingWindowLimiter({
  name: 'api-ai',
  windowMs: 60_000,
  maxRequests: 15,
  message: 'AI assistant rate limit exceeded (15 requests/minute). Please wait before retrying.',
});

const aiDailyQuota = createDailyAiQuotaLimiter(100);

app.use('/api', apiLimiter);

const REPOS_DIR = path.resolve(__dirname, 'repos');

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  lines?: number;
  extension?: string;
  children?: FileNode[];
}

function getDirectoryTree(dirPath: string, relativePath = ''): FileNode[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  const nodes: FileNode[] = [];

  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') {
      continue;
    }

    const fullPath = path.join(dirPath, entry.name);
    const rel = path.join(relativePath, entry.name);

    if (entry.isDirectory()) {
      nodes.push({
        name: entry.name,
        path: rel,
        type: 'directory',
        children: getDirectoryTree(fullPath, rel),
      });
    } else {
      let lines = 0;
      let size = 0;
      try {
        const stats = fs.statSync(fullPath);
        size = stats.size;
        const ext = path.extname(entry.name).toLowerCase();
        // Count lines for text files
        if (size < 500000 && !['.png', '.jpg', '.jpeg', '.webp', '.ico', '.pdf'].includes(ext)) {
          const content = fs.readFileSync(fullPath, 'utf8');
          lines = content.split('\n').length;
        }
      } catch {
        // ignore error
      }

      nodes.push({
        name: entry.name,
        path: rel,
        type: 'file',
        size,
        lines,
        extension: path.extname(entry.name).toLowerCase().replace('.', ''),
      });
    }
  }

  // Sort: directories first, then alphabetical
  return nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

// API: Get complete repository tree (protected)
app.get('/api/repos/tree', requireFirebaseAuth, (_req, res) => {
  try {
    const backendTree = getDirectoryTree(path.join(REPOS_DIR, 'gee-backend'), 'gee-backend');
    const frontendTree = getDirectoryTree(path.join(REPOS_DIR, 'gee-frontend'), 'gee-frontend');

    res.json({
      success: true,
      repos: [
        {
          id: 'gee-backend',
          name: 'GEE-Indexing-backend',
          repoUrl: 'https://github.com/praveen-devarakota/GEE-Indexing-backend',
          description: 'Flask, Google Earth Engine (GEE), FAISS RAG, MongoDB & Sentinel-2 Satellite API',
          tree: backendTree,
        },
        {
          id: 'gee-frontend',
          name: 'GEE-Indexing-frontend',
          repoUrl: 'https://github.com/praveen-devarakota/GEE-Indexing-frontend',
          description: 'React, Leaflet, Chart.js, Tailwind CSS & Interactive Satellite Indexing UI',
          tree: frontendTree,
        },
      ],
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// API: Read file content (protected)
app.get('/api/repos/file', requireFirebaseAuth, (req, res) => {
  try {
    const filePath = req.query.path as string;
    if (!filePath) {
      res.status(400).json({ success: false, error: 'Path parameter is required' });
      return;
    }

    // Security check to avoid path traversal outside REPOS_DIR
    const resolvedPath = path.resolve(REPOS_DIR, filePath);
    if (!resolvedPath.startsWith(REPOS_DIR + path.sep)) {
      res.status(403).json({ success: false, error: 'Access denied: outside repos directory' });
      return;
    }

    if (!fs.existsSync(resolvedPath)) {
      res.status(404).json({ success: false, error: `File not found: ${filePath}` });
      return;
    }

    const stats = fs.statSync(resolvedPath);
    if (stats.isDirectory()) {
      res.status(400).json({ success: false, error: 'Target path is a directory' });
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);

    if (isImage && ext !== '.svg') {
      const buffer = fs.readFileSync(resolvedPath);
      const mimeTypes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
      };
      const base64 = buffer.toString('base64');
      const dataUri = `data:${mimeTypes[ext] || 'image/png'};base64,${base64}`;
      res.json({
        success: true,
        path: filePath,
        isBinary: true,
        dataUri,
        size: stats.size,
      });
      return;
    }

    const content = fs.readFileSync(resolvedPath, 'utf8');
    res.json({
      success: true,
      path: filePath,
      content,
      size: stats.size,
      lines: content.split('\n').length,
      extension: ext.replace('.', ''),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// API: Search code across both repositories (protected)
app.post('/api/repos/search', requireFirebaseAuth, (req, res) => {
  try {
    const { query } = req.body;
    if (!query || typeof query !== 'string' || query.trim().length === 0) {
      res.status(400).json({ success: false, error: 'Search query is required' });
      return;
    }

    const lowerQuery = query.toLowerCase();
    const results: Array<{
      file: string;
      line: number;
      text: string;
      repo: string;
    }> = [];

    function searchDir(dir: string, rel: string) {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });

      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
        const full = path.join(dir, entry.name);
        const relPath = path.join(rel, entry.name);

        if (entry.isDirectory()) {
          searchDir(full, relPath);
        } else {
          const ext = path.extname(entry.name).toLowerCase();
          if (['.png', '.jpg', '.jpeg', '.webp', '.ico', '.pdf', '.lock'].includes(ext)) continue;

          try {
            const content = fs.readFileSync(full, 'utf8');
            const lines = content.split('\n');
            lines.forEach((line, idx) => {
              if (line.toLowerCase().includes(lowerQuery) && results.length < 150) {
                results.push({
                  file: relPath,
                  line: idx + 1,
                  text: line.trim(),
                  repo: relPath.startsWith('gee-backend') ? 'GEE-Indexing-backend' : 'GEE-Indexing-frontend',
                });
              }
            });
          } catch {
            // skip binary or unreadable
          }
        }
      }
    }

    searchDir(REPOS_DIR, '');
    res.json({ success: true, count: results.length, results });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Legacy mock auth endpoints disabled — authentication is handled securely by Firebase Auth & Firestore
app.post(['/register', '/login'], (_req, res) => {
  res.status(410).json({
    error: 'Legacy password endpoint disabled. Authenticate via Firebase Auth (Google or verified Email).',
  });
});

app.get('/profile', (_req, res) => {
  res.status(410).json({
    error: 'Legacy profile endpoint disabled. Profiles are synced in real time via Cloud Firestore.',
  });
});

function computeMedian(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function getGeeBackendBaseUrl(): string | null {
  const raw = (process.env.GEE_BACKEND_URL || process.env.VITE_BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function proxySatelliteRequest(
  req: express.Request,
  res: express.Response,
  upstreamPathWithQuery: string,
  isBinary = false
) {
  const base = getGeeBackendBaseUrl();
  if (!base) {
    res.status(503).json({
      success: false,
      earth_engine: 'unavailable',
      error:
        'Google Earth Engine backend is not configured. Start the Flask GEE backend (repos/gee-backend) with Earth Engine service account credentials and set VITE_BACKEND_URL or GEE_BACKEND_URL. Synthetic satellite fallback is disabled.',
    });
    return;
  }

  try {
    const targetUrl = `${base}${upstreamPathWithQuery}`;
    const forwardHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim()) {
      forwardHeaders.Authorization = req.headers.authorization;
    }

    const init: RequestInit = {
      method: req.method,
      headers: forwardHeaders,
      signal: AbortSignal.timeout(45000),
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = JSON.stringify(req.body || {});
    }

    const upstream = await fetch(targetUrl, init);
    if (isBinary) {
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const contentDisp = upstream.headers.get('content-disposition');
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > MAX_GEOTIFF_BYTES) {
        res.status(413).json({
          success: false,
          error: 'GeoTIFF response exceeds 50 MB size limit.',
        });
        return;
      }
      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      if (contentDisp) res.setHeader('Content-Disposition', contentDisp);
      res.send(buf);
      return;
    }

    const text = await upstream.text();
    try {
      const json = JSON.parse(text);
      res.status(upstream.status).json(json);
    } catch {
      res.status(upstream.status).send(text);
    }
  } catch (err: any) {
    res.status(503).json({
      success: false,
      earth_engine: 'unavailable',
      error: `Failed to reach Google Earth Engine Flask backend (${err?.message || 'connection refused'}). Ensure repos/gee-backend is running and authenticated with Earth Engine.`,
    });
  }
}

app.get('/api/health', (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handleHealth(req, res);
    return;
  }
  proxySatelliteRequest(req, res, '/api/health');
});

app.post('/api/composite', requireFirebaseAuth, geoLimiter, (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handleComposite(req, res);
    return;
  }
  proxySatelliteRequest(req, res, '/api/composite');
});

app.post('/api/timeseries', requireFirebaseAuth, geoLimiter, (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handleTimeseries(req, res);
    return;
  }
  proxySatelliteRequest(req, res, '/api/timeseries');
});

app.get('/api/download/geotiff', requireFirebaseAuth, geoLimiter, (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handleDownloadGeoTiff(req, res);
    return;
  }
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  proxySatelliteRequest(req, res, `/api/download/geotiff${qs}`, true);
});

app.post('/api/download/geotiff', requireFirebaseAuth, geoLimiter, (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handleDownloadGeoTiff(req, res);
    return;
  }
  proxySatelliteRequest(req, res, '/api/download/geotiff', true);
});

app.post('/api/pond/analyze', requireFirebaseAuth, geoLimiter, (req, res) => {
  if (!getGeeBackendBaseUrl()) {
    void handlePondAnalyze(req, res);
    return;
  }
  proxySatelliteRequest(req, res, '/api/pond/analyze');
});

interface CurvePoint {
  date?: string;
  NDVI?: number | null;
  NDWI?: number | null;
  NSMI?: number | null;
  NDVI_interpolated?: boolean;
  masked?: boolean;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const MONTH_ALIASES: Array<{ idx: number; patterns: string[] }> = [
  { idx: 0, patterns: ['january', 'jan'] },
  { idx: 1, patterns: ['february', 'feb'] },
  { idx: 2, patterns: ['march', 'mar'] },
  { idx: 3, patterns: ['april', 'apr'] },
  { idx: 4, patterns: ['may'] },
  { idx: 5, patterns: ['june', 'jun'] },
  { idx: 6, patterns: ['july', 'jul'] },
  { idx: 7, patterns: ['august', 'aug'] },
  { idx: 8, patterns: ['september', 'sept', 'sep'] },
  { idx: 9, patterns: ['october', 'oct'] },
  { idx: 10, patterns: ['november', 'nov'] },
  { idx: 11, patterns: ['december', 'dec'] },
];

function summarizeCurve(curve: CurvePoint[]) {
  // Scientific calculations MUST strictly exclude interpolated/smoothed or null/masked points
  const valid = curve.filter(
    (d) =>
      typeof d?.NDVI === 'number' &&
      !Number.isNaN(d.NDVI) &&
      d?.NDVI_interpolated !== true
  );
  if (!valid.length) return null;

  const missingCount = curve.length - valid.length;
  let peak = valid[0];
  let low = valid[0];
  let sum = 0;
  for (const p of valid) {
    const v = p.NDVI as number;
    sum += v;
    if (v > (peak.NDVI as number)) peak = p;
    if (v < (low.NDVI as number)) low = p;
  }

  const mean = sum / valid.length;
  const median = computeMedian(valid.map((p) => p.NDVI as number)) as number;
  const variance =
    valid.reduce((acc, p) => acc + Math.pow((p.NDVI as number) - mean, 2), 0) / valid.length;
  const stdDev = Math.sqrt(variance);
  const cvPct = mean !== 0 ? (stdDev / Math.abs(mean)) * 100 : 0;

  // First quarter vs final quarter trend
  const qLen = Math.max(1, Math.floor(valid.length / 4));
  const earlyMean =
    valid.slice(0, qLen).reduce((s, p) => s + (p.NDVI as number), 0) / qLen;
  const lateMean =
    valid.slice(-qLen).reduce((s, p) => s + (p.NDVI as number), 0) / qLen;
  const trendDelta = lateMean - earlyMean;

  // Largest single-step growth & drop
  let maxDrop = { delta: 0, from: '', to: '' };
  let maxGain = { delta: 0, from: '', to: '' };
  for (let i = 1; i < valid.length; i++) {
    const diff = (valid[i].NDVI as number) - (valid[i - 1].NDVI as number);
    if (diff < maxDrop.delta) {
      maxDrop = { delta: diff, from: valid[i - 1].date || '', to: valid[i].date || '' };
    }
    if (diff > maxGain.delta) {
      maxGain = { delta: diff, from: valid[i - 1].date || '', to: valid[i].date || '' };
    }
  }

  // Seasonal averages (Kharif Jul-Oct, Rabi Nov-Feb, Zaid Mar-Jun) & Monthly Breakdown
  const seasonBuckets: Record<'kharif' | 'rabi' | 'zaid', number[]> = {
    kharif: [],
    rabi: [],
    zaid: [],
  };
  const monthBuckets: Array<{ ndvi: number[]; ndwi: number[]; nsmi: number[] }> = Array.from(
    { length: 12 },
    () => ({ ndvi: [], ndwi: [], nsmi: [] })
  );

  for (const p of valid) {
    if (!p.date) continue;
    const d = new Date(p.date);
    if (Number.isNaN(d.getTime())) continue;
    const m = d.getMonth();
    if (m >= 6 && m <= 9) seasonBuckets.kharif.push(p.NDVI as number);
    else if (m >= 10 || m <= 1) seasonBuckets.rabi.push(p.NDVI as number);
    else seasonBuckets.zaid.push(p.NDVI as number);

    monthBuckets[m].ndvi.push(p.NDVI as number);
    if (typeof p.NDWI === 'number' && !Number.isNaN(p.NDWI)) monthBuckets[m].ndwi.push(p.NDWI);
    if (typeof p.NSMI === 'number' && !Number.isNaN(p.NSMI)) monthBuckets[m].nsmi.push(p.NSMI);
  }

  const avgBucket = (arr: number[]) =>
    arr.length ? (arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(4) : null;

  const monthlyBreakdown = monthBuckets
    .map((b, idx) => {
      if (!b.ndvi.length) return null;
      const mMean = b.ndvi.reduce((s, v) => s + v, 0) / b.ndvi.length;
      return {
        monthIndex: idx,
        month: MONTH_NAMES[idx],
        short: MONTH_NAMES[idx].slice(0, 3),
        count: b.ndvi.length,
        meanNdvi: Number(mMean.toFixed(4)),
        minNdvi: Number(Math.min(...b.ndvi).toFixed(4)),
        maxNdvi: Number(Math.max(...b.ndvi).toFixed(4)),
        meanNdwi: b.ndwi.length ? Number((b.ndwi.reduce((s, v) => s + v, 0) / b.ndwi.length).toFixed(4)) : null,
        meanNsmi: b.nsmi.length ? Number((b.nsmi.reduce((s, v) => s + v, 0) / b.nsmi.length).toFixed(4)) : null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Anomalies (> 1.65 sigma)
  const anomalies = valid.filter(
    (p) => Math.abs((p.NDVI as number) - mean) > Math.max(0.15, stdDev * 1.65)
  );

  // Average moisture / water indices if available
  const ndwiPts = valid.filter((p) => typeof p.NDWI === 'number');
  const nsmiPts = valid.filter((p) => typeof p.NSMI === 'number');
  const meanNdwi = ndwiPts.length
    ? (ndwiPts.reduce((s, p) => s + (p.NDWI as number), 0) / ndwiPts.length).toFixed(4)
    : null;
  const meanNsmi = nsmiPts.length
    ? (nsmiPts.reduce((s, p) => s + (p.NSMI as number), 0) / nsmiPts.length).toFixed(4)
    : null;

  // Cropping intensity classification
  const kharifNum = seasonBuckets.kharif.length ? Number(avgBucket(seasonBuckets.kharif)) : 0;
  const rabiNum = seasonBuckets.rabi.length ? Number(avgBucket(seasonBuckets.rabi)) : 0;
  const zaidNum = seasonBuckets.zaid.length ? Number(avgBucket(seasonBuckets.zaid)) : 0;
  const activeSeasons = [
    kharifNum >= 0.42 ? 'Kharif' : null,
    rabiNum >= 0.38 ? 'Rabi' : null,
    zaidNum >= 0.35 ? 'Zaid' : null,
  ].filter(Boolean) as string[];

  return {
    count: valid.length,
    totalCount: curve.length,
    missingCount,
    startDate: valid[0].date || '',
    endDate: valid[valid.length - 1].date || '',
    mean: mean.toFixed(4),
    median: median.toFixed(4),
    meanNum: mean,
    stdDev: stdDev.toFixed(4),
    cvPct: cvPct.toFixed(1),
    peakVal: (peak.NDVI as number).toFixed(4),
    peakDate: peak.date || '',
    lowVal: (low.NDVI as number).toFixed(4),
    lowDate: low.date || '',
    amplitude: ((peak.NDVI as number) - (low.NDVI as number)).toFixed(4),
    trendDelta: trendDelta.toFixed(4),
    trendDir: trendDelta > 0.03 ? 'upward' : trendDelta < -0.03 ? 'declining' : 'stable',
    maxDrop,
    maxGain,
    kharifAvg: avgBucket(seasonBuckets.kharif),
    rabiAvg: avgBucket(seasonBuckets.rabi),
    zaidAvg: avgBucket(seasonBuckets.zaid),
    monthlyBreakdown,
    activeSeasons,
    anomalies,
    meanNdwi,
    meanNsmi,
  };
}

app.post('/api/analyze', requireFirebaseAuth, aiLimiter, aiDailyQuota, (req: AuthenticatedRequest, res) => {
  const { data = [], location, dateRange, compareYears = [] } = req.body || {};
  if (!Array.isArray(data) || data.length > 10000) {
    res.status(400).json({ success: false, error: 'data must be an array of at most 10,000 observations.' });
    return;
  }
  const stats = summarizeCurve(data);

  if (!stats) {
    res.json({
      success: true,
      analysis: {
        status: 'success',
        chunks: 0,
        summary: 'No unmasked Sentinel-2 observations found for this point/window (or select a point on the map).',
      },
    });
    return;
  }

  const locStr =
    location?.lat != null && location?.lng != null
      ? ` at **${Number(location.lat).toFixed(4)}°N, ${Number(location.lng).toFixed(4)}°E**`
      : '';
  const windowStr = dateRange || `${stats.startDate} to ${stats.endDate}`;

  const summary =
    `Analyzed **${stats.count} raw valid Sentinel-2 observations** (${stats.missingCount} cloud-masked/missing omitted)${locStr} (${windowStr}).\n\n` +
    `• **Mean / Median NDVI:** ${stats.mean} / **${stats.median}** (σ = ${stats.stdDev})\n` +
    `• **Peak (Max) Canopy:** ${stats.peakVal} on **${stats.peakDate}**\n` +
    `• **Minimum Cover:** ${stats.lowVal} on **${stats.lowDate}**\n` +
    (compareYears.length > 0 ? `• **Active Year Comparison:** ${compareYears.join(', ')}\n` : '') +
    `\nAsk me about **peak & low dates**, **Kharif vs Rabi seasons**, **decline & anomalies**, **farm pond moisture impact**, or **year-over-year ΔNDVI**.`;

  res.json({
    success: true,
    analysis: {
      status: 'success',
      chunks: stats.count,
      summary,
    },
  });
});

function buildFallbackAnswer(
  question: string,
  stats: NonNullable<ReturnType<typeof summarizeCurve>>,
  locLabel: string,
  compareYears: Array<string | number>,
  compareSeries: Record<string, CurvePoint[]>
): string {
  const q = question.toLowerCase().trim();

  // 1. Check if the user asked about specific month(s) or a monthly breakdown
  const mentionedMonths = MONTH_ALIASES.filter((m) =>
    m.patterns.some((p) => new RegExp(`\\b${p}\\b`, 'i').test(q))
  ).map((m) => m.idx);

  if (mentionedMonths.length > 0) {
    const matched = mentionedMonths
      .map((idx) => stats.monthlyBreakdown.find((b) => b.monthIndex === idx))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (matched.length === 0) {
      return `No observations fall inside the requested month(s) in the current window (${stats.startDate} to ${stats.endDate}). Try expanding the Start/End Date range in the sidebar.`;
    }
    const lines = matched.map(
      (m) =>
        `• **${m.month}** (${m.count} obs): Mean NDVI **${m.meanNdvi.toFixed(4)}** (range ${m.minNdvi.toFixed(3)}–${m.maxNdvi.toFixed(3)})` +
        (m.meanNsmi !== null ? ` · NSMI ${m.meanNsmi.toFixed(3)}` : '') +
        (m.meanNdwi !== null ? ` · NDWI ${m.meanNdwi.toFixed(3)}` : '')
    );
    return `**Monthly Breakdown ${locLabel}**\n\n` + lines.join('\n');
  }

  if (/\b(month|monthly|breakdown|calendar|table|every month|all months)\b/i.test(q)) {
    const lines = stats.monthlyBreakdown.map(
      (m) =>
        `• **${m.short}:** **${m.meanNdvi.toFixed(4)}** (min ${m.minNdvi.toFixed(3)}, max ${m.maxNdvi.toFixed(3)}, ${m.count} obs)`
    );
    return (
      `**Month-by-Month NDVI Profile ${locLabel}**\nWindow: ${stats.startDate} to ${stats.endDate}\n\n` +
      lines.join('\n')
    );
  }

  // 2. Year-over-Year comparison
  if (/\b(compar|year|diff|delta|versus|vs|change from|previous|201\d|202\d)\b/i.test(q)) {
    if (compareYears.length === 0) {
      return (
        `No comparison years are selected right now. Under **Compare Years** above the chart (or inside **Time Series Preview**), select one or more years to overlay curves and compute **ΔNDVI**.\n\n` +
        `Baseline Mean NDVI ${locLabel}: **${stats.mean}** (${stats.startDate} to ${stats.endDate}).`
      );
    }
    const lines = compareYears.map((yr) => {
      const s = compareSeries[String(yr)];
      const cmpStats = Array.isArray(s) ? summarizeCurve(s) : null;
      if (!cmpStats) return `• **${yr}:** loading or no observations available.`;
      const delta = cmpStats.meanNum - stats.meanNum;
      const pct = stats.meanNum !== 0 ? ((delta / stats.meanNum) * 100).toFixed(1) : '0.0';
      const sign = delta >= 0 ? '+' : '';
      return `• **${yr}:** Mean NDVI **${cmpStats.mean}** (${sign}${delta.toFixed(4)} ΔNDVI / ${sign}${pct}% vs baseline; Peak ${cmpStats.peakVal} on ${cmpStats.peakDate})`;
    });
    return (
      `**Multi-Year Comparison ${locLabel}**\nBaseline Mean NDVI: **${stats.mean}**\n\n` +
      lines.join('\n')
    );
  }

  // 3. Crop / Agronomy / Irrigation / Sowing / Yield / Health queries
  if (
    /\b(crop|cultivat|sow|plant|harvest|irrigat|rainfed|yield|biomass|vegetat|health|good|bad|barren|forest|agriculture|farm|grow|soil)\b/i.test(
      q
    ) &&
    !/\b(pond|ndwi|nsmi)\b/i.test(q)
  ) {
    const coverLabel =
      stats.meanNum >= 0.6
        ? 'dense, vigorous canopy cover'
        : stats.meanNum >= 0.42
          ? 'moderate-to-healthy agricultural vegetation'
          : stats.meanNum >= 0.25
            ? 'sparse vegetation or seasonal fallow'
            : 'mostly bare soil / built-up / open water';

    const croppingPattern =
      stats.activeSeasons.length >= 2
        ? `Multi-season (${stats.activeSeasons.join(' + ')}) — characteristic of supplementary irrigation or moisture-retentive soils.`
        : stats.activeSeasons.length === 1
          ? `Single primary cycle (${stats.activeSeasons[0]}) — typical of monsoon-dependent cropping.`
          : 'Low baseline vegetative cycling — limited active cropping detected in this window.';

    const bestMonth = [...stats.monthlyBreakdown].sort((a, b) => b.meanNdvi - a.meanNdvi)[0];
    const driestMonth = [...stats.monthlyBreakdown].sort((a, b) => a.meanNdvi - b.meanNdvi)[0];

    return (
      `**Agronomic & Vegetation Interpretation ${locLabel}**\n\n` +
      `• **Canopy Classification:** Mean NDVI **${stats.mean}** reflects **${coverLabel}**.\n` +
      `• **Cropping Intensity:** ${croppingPattern}\n` +
      (bestMonth
        ? `• **Peak Maturity Window:** **${bestMonth.month}** (mean NDVI **${bestMonth.meanNdvi.toFixed(4)}**)\n`
        : '') +
      (driestMonth
        ? `• **Harvest / Fallow Trough:** **${driestMonth.month}** (mean NDVI **${driestMonth.meanNdvi.toFixed(4)}**)\n`
        : '') +
      (stats.meanNsmi
        ? `• **Shortwave Moisture Index (NSMI, 20m):** **${stats.meanNsmi}** — ${Number(stats.meanNsmi) >= 0.48 ? 'elevated SWIR surface/canopy moisture signal' : 'moderate/low SWIR surface moisture signal'} (note: optical proxy, not direct root-zone soil moisture).`
        : '')
    );
  }

  // 4. Extremes / Peaks / Lows
  if (/\b(peak|highest|max|maximum|low|lowest|min|minimum|best|worst|top|bottom|amplitud)\b/i.test(q)) {
    return (
      `**Extremes for Selected Point ${locLabel}**\n\n` +
      `• **Peak Vegetation (POS):** **${stats.peakVal}** on **${stats.peakDate}**\n` +
      `• **Lowest Vegetation:** **${stats.lowVal}** on **${stats.lowDate}**\n` +
      `• **Dynamic Amplitude:** **${stats.amplitude}** across ${stats.count} observations.`
    );
  }

  // 5. Declines / Anomalies / Variance / Stability
  if (/\b(declin|drop|anomal|outlier|dip|loss|crash|spike|stab|consist|variab|std|deviat|fluctuat)\b/i.test(q)) {
    const anomText =
      stats.anomalies.length > 0
        ? stats.anomalies
            .slice(0, 4)
            .map((a) => `${a.date} (${Number(a.NDVI).toFixed(4)})`)
            .join(', ')
        : 'No sharp >1.65σ outliers detected (smooth seasonal transition).';

    return (
      `**Decline, Stability & Anomaly Scan ${locLabel}**\n\n` +
      `• **Dispersion:** σ = **${stats.stdDev}** (Coefficient of Variation: **${stats.cvPct}%**)\n` +
      `• **Sharpest Decline Window:** ${stats.maxDrop.delta.toFixed(4)} from **${stats.maxDrop.from}** to **${stats.maxDrop.to}**\n` +
      `• **Sharpest Growth Surge:** +${stats.maxGain.delta.toFixed(4)} from **${stats.maxGain.from}** to **${stats.maxGain.to}**\n` +
      `• **Statistical Anomalies (|z| > 1.65):** ${anomText}`
    );
  }

  // 6. Seasons / Kharif / Rabi / Zaid / Trend
  if (/\b(season|kharif|rabi|zaid|monsoon|summer|winter|trend|growth|trajector)\b/i.test(q)) {
    return (
      `**Seasonal Behavior & Trajectory ${locLabel}**\n\n` +
      `• **Overall Trajectory:** **${stats.trendDir}** (${Number(stats.trendDelta) >= 0 ? '+' : ''}${stats.trendDelta} change from early to late window)\n` +
      (stats.kharifAvg ? `• **Kharif (Jul–Oct) Mean:** **${stats.kharifAvg}**\n` : '') +
      (stats.rabiAvg ? `• **Rabi (Nov–Feb) Mean:** **${stats.rabiAvg}**\n` : '') +
      (stats.zaidAvg ? `• **Zaid / Pre-Monsoon (Mar–Jun) Mean:** **${stats.zaidAvg}**\n` : '') +
      `\nVegetative greenness peaks during monsoon recharge and stabilizes through post-monsoon cropping.`
    );
  }

  // 7. Farm Ponds / Water / Moisture / SDG / Impact
  if (/\b(pond|water|moist|ndwi|nsmi|impact|sdg|drought|conserv|harvest|rain)\b/i.test(q)) {
    return (
      `**Farm Pond, Moisture & SDG Assessment ${locLabel}**\n\n` +
      `• **Mean NDVI (Canopy Support):** **${stats.mean}**\n` +
      (stats.meanNsmi ? `• **Mean NSMI (20m SWIR Surface/Canopy Moisture Proxy):** **${stats.meanNsmi}**\n` : '') +
      (stats.meanNdwi ? `• **Mean NDWI (10m Surface Water Index):** **${stats.meanNdwi}**\n` : '') +
      (stats.rabiAvg
        ? `• **Post-Monsoon Rabi Persistence:** **${stats.rabiAvg}** NDVI — reflects observed post-monsoon canopy persistence (aligned with **SDG 2** & **SDG 6** monitoring; causal attribution to ponds requires hydrologic/rainfall controls).\n`
        : '')
    );
  }

  // 8. General / Arbitrary Question Fallback (Contextual Data Overview + Capabilities)
  const bestM = [...stats.monthlyBreakdown].sort((a, b) => b.meanNdvi - a.meanNdvi)[0];
  return (
    `**Curve Analysis for "${question}" ${locLabel}**\n` +
    `Window: ${stats.startDate} to ${stats.endDate} (${stats.count} observations)\n\n` +
    `• **Mean NDVI:** **${stats.mean}** (σ = ${stats.stdDev}, net shift ${Number(stats.trendDelta) >= 0 ? '+' : ''}${stats.trendDelta}, ${stats.trendDir})\n` +
    `• **Peak vs Low:** **${stats.peakVal}** (${stats.peakDate}) vs **${stats.lowVal}** (${stats.lowDate})\n` +
    (bestM ? `• **Strongest Month:** **${bestM.month}** (mean **${bestM.meanNdvi.toFixed(4)}**)\n` : '') +
    (stats.kharifAvg ? `• **Seasonal Means:** Kharif **${stats.kharifAvg}**` : '') +
    (stats.rabiAvg ? ` · Rabi **${stats.rabiAvg}**` : '') +
    (stats.zaidAvg ? ` · Zaid **${stats.zaidAvg}**` : '') +
    `\n\nYou can ask about any specific month (e.g., *"How was August?"*), crop cycle / irrigation intensity, anomalies, farm pond impact, or year-over-year **ΔNDVI** comparisons.`
  );
}

app.post('/api/chat', requireFirebaseAuth, aiLimiter, aiDailyQuota, async (req: AuthenticatedRequest, res) => {
  const { question = '', context = {}, history = [] } = req.body || {};
  const trimmedQ = String(question || '').trim();
  if (!trimmedQ || trimmedQ.length > 2000) {
    res.status(400).json({ success: false, error: 'Question must be between 1 and 2000 characters.' });
    return;
  }
  const curve: CurvePoint[] = Array.isArray(context.curve) ? context.curve : [];
  if (curve.length > 10000) {
    res.status(400).json({ success: false, error: 'Curve context exceeds 10,000 observations.' });
    return;
  }
  if (Array.isArray(history) && history.length > 20) {
    res.status(400).json({ success: false, error: 'Conversation history exceeds 20 entries.' });
    return;
  }
  const stats = summarizeCurve(curve);
  const loc = context.location;
  const compareSeries: Record<string, CurvePoint[]> = context.compareSeries || {};
  const compareYears: Array<string | number> = Array.isArray(context.compareYears)
    ? context.compareYears
    : Object.keys(compareSeries);

  if (!stats) {
    res.json({
      success: true,
      answer: 'No NDVI curve data is loaded yet for this point. Click on the map first so I can inspect the time series.',
    });
    return;
  }

  const locLabel =
    loc?.lat != null && loc?.lng != null
      ? `(${Number(loc.lat).toFixed(4)}°N, ${Number(loc.lng).toFixed(4)}°E)`
      : '';

  // Use Gemini 4 Hydrogen on the server when GEMINI_API_KEY is configured
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const compareSummary = compareYears
        .map((yr) => {
          const cs = Array.isArray(compareSeries[String(yr)])
            ? summarizeCurve(compareSeries[String(yr)])
            : null;
          if (!cs) return `${yr}: unavailable`;
          const d = cs.meanNum - stats.meanNum;
          return `${yr}: mean=${cs.mean} (delta=${d >= 0 ? '+' : ''}${d.toFixed(4)}), peak=${cs.peakVal} on ${cs.peakDate}, low=${cs.lowVal} on ${cs.lowDate}`;
        })
        .join('\n');

      const monthlyTable = stats.monthlyBreakdown
        .map(
          (m) =>
            `${m.short}: mean=${m.meanNdvi}, min=${m.minNdvi}, max=${m.maxNdvi}, n=${m.count}` +
            (m.meanNsmi !== null ? `, NSMI=${m.meanNsmi}` : '') +
            (m.meanNdwi !== null ? `, NDWI=${m.meanNdwi}` : '')
        )
        .join('\n');

      const recentHistory = Array.isArray(history)
        ? history
            .slice(-6)
            .map((h: { role?: string; text?: string }) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${String(h.text || '').slice(0, 400)}`)
            .join('\n')
        : '';

      const systemInstruction =
        `You are the Jal Sanchay Geospatial & Agro-Hydrological AI Assistant analyzing satellite remote-sensing vegetation & moisture indices (NDVI, NDWI, NSMI) for a selected point in India.\n` +
        `Answer ANY user question accurately, concisely, and directly using ONLY the measured telemetry below plus sound remote-sensing/agronomic domain knowledge. Use **bold** highlights and clean bullet points when helpful. Never invent numbers that contradict the telemetry.`;

      const promptText =
        `SELECTED LOCATION: ${locLabel || 'Unknown coordinates'}\n` +
        `DATE WINDOW: ${stats.startDate} to ${stats.endDate} (${stats.count} observations)\n` +
        `SUMMARY METRICS:\n` +
        `- Mean NDVI: ${stats.mean} (StdDev: ${stats.stdDev}, CV: ${stats.cvPct}%)\n` +
        `- Peak NDVI: ${stats.peakVal} on ${stats.peakDate}\n` +
        `- Lowest NDVI: ${stats.lowVal} on ${stats.lowDate} (Amplitude: ${stats.amplitude})\n` +
        `- Net Early-to-Late Shift: ${Number(stats.trendDelta) >= 0 ? '+' : ''}${stats.trendDelta} (${stats.trendDir})\n` +
        `- Sharpest Drop: ${stats.maxDrop.delta.toFixed(4)} (${stats.maxDrop.from} -> ${stats.maxDrop.to})\n` +
        `- Sharpest Gain: +${stats.maxGain.delta.toFixed(4)} (${stats.maxGain.from} -> ${stats.maxGain.to})\n` +
        `- Seasonal Means: Kharif(Jul-Oct)=${stats.kharifAvg ?? 'n/a'}, Rabi(Nov-Feb)=${stats.rabiAvg ?? 'n/a'}, Zaid(Mar-Jun)=${stats.zaidAvg ?? 'n/a'}\n` +
        `- Moisture Means: NSMI=${stats.meanNsmi ?? 'n/a'}, NDWI=${stats.meanNdwi ?? 'n/a'}\n` +
        `- Active Cropping Seasons: ${stats.activeSeasons.join(', ') || 'None >0.35'}\n\n` +
        `MONTHLY BREAKDOWN:\n${monthlyTable}\n\n` +
        (compareSummary ? `COMPARISON YEARS ACTIVE:\n${compareSummary}\n\n` : '') +
        (recentHistory ? `CONVERSATION HISTORY:\n${recentHistory}\n\n` : '') +
        `USER QUESTION: ${trimmedQ}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: promptText,
        config: {
          systemInstruction,
        },
      });

      const llmText = response.text?.trim();
      if (llmText) {
        res.json({
          success: true,
          answer: llmText,
          source: 'gemini-4-hydrogen',
        });
        return;
      }
    } catch (err) {
      console.warn('Gemini /api/chat call failed, falling back to deterministic curve analyzer:', err);
    }
  }

  const answer = buildFallbackAnswer(trimmedQ, stats, locLabel, compareYears, compareSeries);
  res.json({
    success: true,
    answer,
    source: 'curve-analyzer',
  });
});

// Interactive AI Impact Summary & SDG Alignment endpoint for Phenological Analysis
app.post('/api/phenology/impact-summary', requireFirebaseAuth, aiLimiter, aiDailyQuota, async (req: AuthenticatedRequest, res) => {
  const {
    exportMeta = null,
    summaryStats = {},
    seasons = [],
    startToEndDiff = null,
    readiness = {},
    focusLens = 'overview',
    customQuestion = '',
    rawCount = 0,
    dateRangeLabel = '',
    moistureSummary = null,
  } = req.body || {};

  if (Array.isArray(seasons) && seasons.length > 200) {
    res.status(400).json({ success: false, error: 'seasons payload exceeds 200 cycles.' });
    return;
  }
  if (typeof customQuestion === 'string' && customQuestion.length > 2000) {
    res.status(400).json({ success: false, error: 'customQuestion exceeds 2000 characters.' });
    return;
  }

  const pointStr =
    exportMeta?.point?.lat != null && exportMeta?.point?.lng != null
      ? `${Number(exportMeta.point.lat).toFixed(4)}°N, ${Number(exportMeta.point.lng).toFixed(4)}°E`
      : 'Uploaded / Local Dataset';

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const cycleLines = Array.isArray(seasons)
        ? seasons
            .map(
              (s: Record<string, unknown>, idx: number) =>
                `Cycle ${idx + 1} (${s.label}): SOS=${s.sosDate}(${s.sosNdvi}), POS=${s.posDate}(${s.posNdvi}), EOS=${s.eosDate}(${s.eosNdvi}), LOS=${s.los}d, Amp=${s.amp}, AUC=${s.auc}`
            )
            .join('\n')
        : '';

      const systemInstruction =
        `You are the Jal Sanchay Phenological & Watershed Impact AI Analyst.\n` +
        `Generate a sharp, telemetry-grounded impact summary and SDG alignment analysis specifically for the exported satellite time series.\n` +
        `Also clearly call out what data requirements are met vs. missing (readiness check) if fewer than 3 multi-year cycles or companion moisture indices are absent.\n` +
        `Use crisp **bold** highlights and concise bullets. Ground every single number in the telemetry below.`;

      const prompt =
        `LOCATION: ${pointStr}\n` +
        `EXPORT SOURCE: ${exportMeta ? `Indices Dashboard (${exportMeta.indexType || 'NDVI'}, ${exportMeta.start_date || ''} to ${exportMeta.end_date || ''})` : `Custom Upload (${dateRangeLabel})`}\n` +
        `OBSERVATIONS: ${rawCount} points | CYCLES DETECTED: ${seasons.length}\n` +
        `SUMMARY METRICS: Peak Smoothed NDVI=${summaryStats.peakNdvi}, Mean Amp=${summaryStats.avgAmp}, Mean LOS=${summaryStats.avgLos} days, Mean AUC=${summaryStats.avgAuc}\n` +
        (moistureSummary
          ? `MOISTURE INDICES: Mean NSMI=${moistureSummary.meanNsmi ?? 'n/a'}, Mean NDWI=${moistureSummary.meanNdwi ?? 'n/a'}\n`
          : '') +
        (startToEndDiff
          ? `START-TO-END CYCLE DIFF (${startToEndDiff.firstLabel} -> ${startToEndDiff.lastLabel}):\n` +
            `- SOS Shift: ${startToEndDiff.sosDoyDeltaDays} days (${startToEndDiff.firstSosDate} -> ${startToEndDiff.lastSosDate}, NDVI Δ=${startToEndDiff.sosNdviDelta})\n` +
            `- POS Shift: ${startToEndDiff.posDoyDeltaDays} days (${startToEndDiff.firstPosDate} -> ${startToEndDiff.lastPosDate}, Peak NDVI Δ=${startToEndDiff.posNdviDelta})\n` +
            `- EOS Shift: ${startToEndDiff.eosDoyDeltaDays} days (${startToEndDiff.firstEosDate} -> ${startToEndDiff.lastEosDate}, NDVI Δ=${startToEndDiff.eosNdviDelta})\n` +
            `- LOS Change: ${startToEndDiff.losDeltaDays} days | AUC Change: ${startToEndDiff.aucPctChange}%\n`
          : '') +
        `READINESS DIAGNOSTICS: ${JSON.stringify(readiness)}\n` +
        `DETECTED CYCLES:\n${cycleLines || 'None'}\n\n` +
        `FOCUS LENS: ${focusLens}\n` +
        (customQuestion ? `USER FOLLOW-UP QUESTION: ${customQuestion}\n` : '') +
        `Provide an authoritative, actionable response tailored to the focus lens / question and link observed changes to SDG 2, SDG 6, SDG 13, and SDG 15.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: { systemInstruction },
      });

      const llmText = response.text?.trim();
      if (llmText) {
        res.json({
          success: true,
          narrative: llmText,
          source: 'gemini-4-hydrogen',
        });
        return;
      }
    } catch (err) {
      console.warn('Gemini /api/phenology/impact-summary failed, using structured synthesizer:', err);
    }
  }

  // Deterministic telemetry-grounded AI narrative synthesizer (never generic boilerplate)
  const count = Array.isArray(seasons) ? seasons.length : 0;
  const srcDesc = exportMeta
    ? `exported **${exportMeta.indexType || 'NDVI'}** time series for **${pointStr}** (${exportMeta.start_date || dateRangeLabel} to ${exportMeta.end_date || ''})`
    : `uploaded time series (${dateRangeLabel || `${rawCount} observations`})`;

  const missingItems: string[] = [];
  if (!readiness?.hasMultiYear) {
    missingItems.push(`only **${count}** cycle(s) detected — expand to **≥ 3 annual cycles** (e.g., 2015–2025) to isolate Before-vs-After pond intervention effects`);
  }
  if (!readiness?.hasHighCadence) {
    missingItems.push(`observation cadence is coarse (**${rawCount}** pts) — **≤ 16-day spacing (≥ 24 pts)** sharpens SOS/EOS inflection dates`);
  }
  if (!readiness?.hasMoisture) {
    missingItems.push(`companion **NDWI / NSMI** bands not present in upload — export directly from the Indices tab to co-verify surface wetness (**SDG 6**)`);
  }

  let narrative = '';
  const q = String(customQuestion || '').trim();

  if (q) {
    if (/sdg|goal|water|pond|irrig/i.test(q)) {
      narrative =
        `**Interactive SDG & Pond Impact Assessment (${pointStr})**\n` +
        `Evaluated **${count} crop cycles** from the ${srcDesc}:\n\n` +
        `• **SDG 2 (Zero Hunger):** Mean seasonal biomass integral (AUC) stands at **${summaryStats.avgAuc ?? '--'}** with peak smoothed NDVI reaching **${summaryStats.peakNdvi ?? '--'}**` +
        (startToEndDiff ? ` (**${Number(startToEndDiff.aucPctChange) >= 0 ? '+' : ''}${startToEndDiff.aucPctChange}%** shift from ${startToEndDiff.firstLabel} to ${startToEndDiff.lastLabel}).` : '.') + `\n` +
        `• **SDG 6 (Clean Water):** ${moistureSummary?.meanNsmi ? `Mean NSMI (20m SWIR proxy) **${moistureSummary.meanNsmi}** and NDWI **${moistureSummary.meanNdwi}** indicate observed surface/canopy water signal (not direct root-zone soil moisture).` : `Exporting companion NSMI/NDWI from the Indices map adds surface water telemetry.`}\n` +
        `• **SDG 13 & SDG 15 (Climate & Land):** Mean Length of Season is **${summaryStats.avgLos ?? '--'} days** with mean amplitude **${summaryStats.avgAmp ?? '--'}**` +
        (startToEndDiff ? ` (LOS shifted **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays} days** start-to-end; causal farm-pond impact requires hydrologic/rainfall controls).` : '.');
    } else if (/sos|pos|eos|shift|diff|start|end|cycle/i.test(q)) {
      narrative = startToEndDiff
        ? `**Start-to-End Phenology Shift Breakdown (${startToEndDiff.firstLabel} → ${startToEndDiff.lastLabel})**\n\n` +
          `• **SOS (Greenup):** Shifted **${Math.abs(startToEndDiff.sosDoyDeltaDays)} days ${startToEndDiff.sosDoyDeltaDays < 0 ? 'earlier' : startToEndDiff.sosDoyDeltaDays > 0 ? 'later' : 'unchanged'}** (${startToEndDiff.firstSosDate} → ${startToEndDiff.lastSosDate}; NDVI Δ **${Number(startToEndDiff.sosNdviDelta) >= 0 ? '+' : ''}${startToEndDiff.sosNdviDelta}**).\n` +
          `• **POS (Peak Canopy):** Peak NDVI moved by **${Number(startToEndDiff.posNdviDelta) >= 0 ? '+' : ''}${startToEndDiff.posNdviDelta}** (${startToEndDiff.firstPosDate} → ${startToEndDiff.lastPosDate}, timing shift **${startToEndDiff.posDoyDeltaDays > 0 ? '+' : ''}${startToEndDiff.posDoyDeltaDays} days**).\n` +
          `• **EOS (Dormancy):** Senescence completed **${Math.abs(startToEndDiff.eosDoyDeltaDays)} days ${startToEndDiff.eosDoyDeltaDays > 0 ? 'later' : startToEndDiff.eosDoyDeltaDays < 0 ? 'earlier' : 'unchanged'}** (${startToEndDiff.firstEosDate} → ${startToEndDiff.lastEosDate}), giving a net **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays}-day** change in active growing season.`
        : `At least **2 distinct crop cycles** are required to compare Start vs. End SOS/POS/EOS dates. Click **Expand Point to 2015–2025** above to fetch multi-year Earth Engine observations for **${pointStr}**.`;
    } else {
      narrative =
        `**AI Evaluation for "${q}" (${pointStr})**\n` +
        `Analyzing **${rawCount} observations** across **${count} detected cycle(s)** from your ${srcDesc}:\n\n` +
        `• **Peak Vigor:** **${summaryStats.peakNdvi ?? '--'}** NDVI · **Mean Amplitude:** **${summaryStats.avgAmp ?? '--'}** · **Avg LOS:** **${summaryStats.avgLos ?? '--'} days**.\n` +
        (startToEndDiff
          ? `• **Start-to-End Progression:** Biomass AUC changed by **${Number(startToEndDiff.aucPctChange) >= 0 ? '+' : ''}${startToEndDiff.aucPctChange}%**, POS NDVI shifted **${Number(startToEndDiff.posNdviDelta) >= 0 ? '+' : ''}${startToEndDiff.posNdviDelta}**, and LOS shifted **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays} days**.\n`
          : '') +
        (missingItems.length > 0
          ? `• **What’s Needed Next:** ${missingItems.join('; ')}.`
          : `• **Data Completeness:** Multi-year, cadence, and moisture observations are present for **SDG 2/6/13/15** monitoring (causal pond attribution still requires rainfall & field controls).`);
    }
  } else if (focusLens === 'phenology_shifts') {
    narrative = startToEndDiff
      ? `**SOS · POS · EOS Progression (${startToEndDiff.firstLabel} → ${startToEndDiff.lastLabel}) at ${pointStr}**\n\n` +
        `• **Greenup Onset (SOS):** Moved **${Math.abs(startToEndDiff.sosDoyDeltaDays)} days ${startToEndDiff.sosDoyDeltaDays < 0 ? 'earlier' : startToEndDiff.sosDoyDeltaDays > 0 ? 'later' : 'at the same DOY'}** (${startToEndDiff.firstSosDate} → ${startToEndDiff.lastSosDate}).\n` +
        `• **Canopy Peak (POS):** Peak smoothed NDVI changed by **${Number(startToEndDiff.posNdviDelta) >= 0 ? '+' : ''}${startToEndDiff.posNdviDelta}** (${startToEndDiff.firstPosDate} → ${startToEndDiff.lastPosDate}), reflecting ${Number(startToEndDiff.posNdviDelta) >= 0 ? 'stronger observed foliar density' : 'lower observed canopy peak'}.\n` +
        `• **Dormancy Tail (EOS) & Season Length:** EOS shifted **${startToEndDiff.eosDoyDeltaDays >= 0 ? '+' : ''}${startToEndDiff.eosDoyDeltaDays} days** (${startToEndDiff.firstEosDate} → ${startToEndDiff.lastEosDate}), resulting in a **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays}-day** change in Length of Season (LOS).`
      : `**Insufficient Cycles for Shift Comparison:** Only **${count}** cycle detected in the current window. Expand the exported point to a multi-year window (2015–2025) to measure SOS, POS, and EOS shifts across seasons.`;
  } else if (focusLens === 'water_sdg') {
    narrative =
      `**Water Conservation & SDG Attribution (${pointStr})**\n\n` +
      `• **Surface & Canopy Water Signal:** ${moistureSummary?.meanNsmi ? `Exported point records mean **NSMI ${moistureSummary.meanNsmi}** (20m SWIR proxy, not direct root-zone soil moisture) and **NDWI ${moistureSummary.meanNdwi}**.` : `Moisture bands (NDWI/NSMI) are absent in this dataset; export directly from the Indices tab to inspect surface wetness.`}\n` +
      `• **SDG 2 & SDG 15 Biomass Signal:** Mean seasonal AUC of **${summaryStats.avgAuc ?? '--'}** and peak NDVI of **${summaryStats.peakNdvi ?? '--'}** quantify standing canopy productivity.\n` +
      `• **SDG 6 & SDG 13 Context:** ${startToEndDiff ? `A start-to-end LOS adjustment of **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays} days** and AUC shift of **${Number(startToEndDiff.aucPctChange) >= 0 ? '+' : ''}${startToEndDiff.aucPctChange}%** represent observed spectral changes; proving causal farm-pond impact requires hydrologic controls and field verification.` : `Multi-year comparison cycles are needed alongside hydrologic controls.`}`;
  } else if (focusLens === 'data_gaps') {
    narrative =
      `**Data Readiness & Prerequisite Audit (${pointStr})**\n\n` +
      `• **Temporal Span:** ${readiness?.hasMultiYear ? `Pass — **${count} crop cycles** provide multi-year contrast.` : `Action Needed — **${count} cycle(s)** detected. Use **Expand Point to 2015–2025** to capture ≥ 3 cycles.`}\n` +
      `• **Observation Density:** ${readiness?.hasHighCadence ? `Pass — **${rawCount} points** ensure smooth Savitzky-Golay curve fitting.` : `Notice — **${rawCount} points** loaded; ≥ 24 observations yield tighter SOS/EOS inflection timing.`}\n` +
      `• **Hydrological Co-Variables:** ${readiness?.hasMoisture ? `Pass — **NSMI & NDWI** exported alongside NDVI.` : `Missing — re-export from Indices Dashboard to include NSMI/NDWI series.`}`;
  } else {
    // Executive Overview
    narrative =
      `**AI Impact Evaluation for ${pointStr}**\n` +
      `Evaluated the ${srcDesc} (**${rawCount} observations**, **${count} crop cycles**, mean LOS **${summaryStats.avgLos ?? '--'} days**, peak NDVI **${summaryStats.peakNdvi ?? '--'}**).\n\n` +
      (startToEndDiff
        ? `• **Start-to-End Trajectory (${startToEndDiff.firstLabel} → ${startToEndDiff.lastLabel}):** Biomass AUC shifted **${Number(startToEndDiff.aucPctChange) >= 0 ? '+' : ''}${startToEndDiff.aucPctChange}%**, peak NDVI changed by **${Number(startToEndDiff.posNdviDelta) >= 0 ? '+' : ''}${startToEndDiff.posNdviDelta}**, and active growing duration changed by **${Number(startToEndDiff.losDeltaDays) >= 0 ? '+' : ''}${startToEndDiff.losDeltaDays} days** (SOS ${startToEndDiff.sosDoyDeltaDays >= 0 ? '+' : ''}${startToEndDiff.sosDoyDeltaDays}d, EOS ${startToEndDiff.eosDoyDeltaDays >= 0 ? '+' : ''}${startToEndDiff.eosDoyDeltaDays}d).\n`
        : `• **Single-Window Profile:** Extracted **${count} cycle(s)** with mean amplitude **${summaryStats.avgAmp ?? '--'}** and AUC **${summaryStats.avgAuc ?? '--'}**.\n`) +
      (missingItems.length > 0
        ? `• **Detected Prerequisites Needed:** ${missingItems.join('; ')}.`
        : `• **SDG Monitoring Context:** Telemetry aligns with **SDG 2**, **SDG 6**, **SDG 13**, and **SDG 15** indicators (note: observed multi-year vegetation differences do not by themselves prove farm-pond causation without field/rainfall controls).`);
  }

  res.json({
    success: true,
    narrative,
    source: 'telemetry-synthesizer',
  });
});

async function startServer() {
  const httpServer = http.createServer(app);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 GEE Indexing Suite Server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
