import type express from 'express';
import zlib from 'zlib';
import buffer from '@turf/buffer';
import difference from '@turf/difference';
import area from '@turf/area';
import {
  type GeoJsonGeometry,
  MAX_GEOTIFF_BYTES,
  estimateBboxSpanMeters,
  geometryBbox,
  validateAndNormalizeGeometry,
  validateDateRange,
  validateIndexType,
  validateMaxCloud,
  validateScale,
} from './validation.ts';
import { encodeFloat32GeoTiff } from './geotiff.ts';

const PC_STAC_URL = 'https://planetarycomputer.microsoft.com/api/stac/v1';
const PC_DATA_URL = 'https://planetarycomputer.microsoft.com/api/data/v1';
const S2_COLLECTION = 'sentinel-2-l2a';
const WORLDCOVER_COLLECTION = 'esa-worldcover';

interface CacheEntry<T> {
  value: T;
  ts: number;
}

const CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_CACHE_SIZE = 1200;
const memoryCache = new Map<string, CacheEntry<unknown>>();
const inflightRequests = new Map<string, Promise<unknown>>();

function getCached<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    memoryCache.delete(key);
    return null;
  }
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.value as T;
}

function setCached<T>(key: string, value: T): void {
  if (memoryCache.size >= MAX_CACHE_SIZE) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, { value, ts: Date.now() });
}

async function coalesceInflight<T>(key: string, worker: () => Promise<T>): Promise<T> {
  const cached = getCached<T>(key);
  if (cached !== null) return cached;

  const existing = inflightRequests.get(key);
  if (existing) return existing as Promise<T>;

  const promise = worker()
    .then((result) => {
      setCached(key, result);
      return result;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  return promise;
}

interface StacFeature {
  id: string;
  properties: Record<string, unknown>;
  bbox?: number[];
  geometry?: GeoJsonGeometry;
  assets?: Record<string, { href?: string }>;
}

const VEGETATION_CLASSES: Array<{
  code: number;
  label: string;
  range: string;
  color: string;
  rgb: [number, number, number];
}> = [
  { code: 1, label: 'Water / Built-up / Non-Vegetated', range: 'NDVI < 0.00', color: '#1d4ed8', rgb: [29, 78, 216] },
  { code: 2, label: 'Bare Soil / Harvested / Fallow', range: '0.00 – 0.20', color: '#b45309', rgb: [180, 83, 9] },
  { code: 3, label: 'Sparse / Early Emergence Crop', range: '0.20 – 0.40', color: '#eab308', rgb: [234, 179, 8] },
  { code: 4, label: 'Moderate Active Crop Canopy', range: '0.40 – 0.60', color: '#4ade80', rgb: [74, 222, 128] },
  { code: 5, label: 'Dense Healthy Vegetation', range: 'NDVI ≥ 0.60', color: '#15803d', rgb: [21, 128, 61] },
];

const WORLDCOVER_CLASSES: Array<{
  code: number;
  label: string;
  color: string;
  rgb: [number, number, number];
}> = [
  { code: 10, label: 'Tree cover', color: '#006400', rgb: [0, 100, 0] },
  { code: 20, label: 'Shrubland', color: '#ffbb22', rgb: [255, 187, 34] },
  { code: 30, label: 'Grassland', color: '#ffff4c', rgb: [255, 255, 76] },
  { code: 40, label: 'Cropland', color: '#f096ff', rgb: [240, 150, 255] },
  { code: 50, label: 'Built-up', color: '#fa0000', rgb: [250, 0, 0] },
  { code: 60, label: 'Bare / sparse vegetation', color: '#b4b4b4', rgb: [180, 180, 180] },
  { code: 70, label: 'Snow and ice', color: '#f0f0f0', rgb: [240, 240, 240] },
  { code: 80, label: 'Permanent water bodies', color: '#0064c8', rgb: [0, 100, 200] },
  { code: 90, label: 'Herbaceous wetland', color: '#0096a0', rgb: [0, 150, 160] },
  { code: 95, label: 'Mangroves', color: '#00cf75', rgb: [0, 207, 117] },
  { code: 100, label: 'Moss and lichen', color: '#fae6a0', rgb: [250, 230, 160] },
];

const WORLDCOVER_LABELS: Record<number, string> = Object.fromEntries(
  WORLDCOVER_CLASSES.map((c) => [c.code, c.label])
);

const INDEX_METADATA: Record<
  string,
  {
    formula: string;
    native_resolution_m: number;
    vis_params: {
      min?: number;
      max?: number;
      palette?: string[];
      discrete?: Array<{ code: number; label: string; range?: string; color: string }>;
    };
  }
> = {
  NDVI: {
    formula: '(B8 - B4) / (B8 + B4)',
    native_resolution_m: 10,
    vis_params: {
      min: -0.2,
      max: 0.9,
      palette: ['#9e2a2b', '#e07a5f', '#f2cc8f', '#a6d96a', '#2d9b6f', '#0f5132'],
    },
  },
  NDWI: {
    formula: '(B3 - B8) / (B3 + B8)',
    native_resolution_m: 10,
    vis_params: {
      min: -0.5,
      max: 0.6,
      palette: ['#8c510a', '#dfc27d', '#c7eae5', '#35978f', '#0369a1'],
    },
  },
  NSMI: {
    formula: '(B11 - B12) / (B11 + B12)',
    native_resolution_m: 20,
    vis_params: {
      min: -0.2,
      max: 0.85,
      palette: ['#b45309', '#fcd34d', '#2dd4bf', '#0284c7'],
    },
  },
  VEGETATION_CLASS: {
    formula: 'NDVI discrete agro-ecological vigor classes (SCL-masked)',
    native_resolution_m: 10,
    vis_params: {
      min: 1,
      max: 5,
      discrete: VEGETATION_CLASSES.map(({ code, label, range, color }) => ({
        code,
        label,
        range,
        color,
      })),
    },
  },
  LAND_USE: {
    formula: 'ESA WorldCover v200 (10m Sentinel-1/2 Classification)',
    native_resolution_m: 10,
    vis_params: {
      min: 10,
      max: 100,
      discrete: WORLDCOVER_CLASSES.map(({ code, label, color }) => ({
        code,
        label,
        color,
      })),
    },
  },
  TRUE_COLOR: {
    formula: '[B4, B3, B2]',
    native_resolution_m: 10,
    vis_params: { min: 0, max: 3000 },
  },
};

function geometryCentroid(geom: GeoJsonGeometry): { lat: number; lng: number } {
  if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
    return {
      lng: Number(geom.coordinates[0]),
      lat: Number(geom.coordinates[1]),
    };
  }
  const [minLng, minLat, maxLng, maxLat] = geometryBbox(geom);
  return {
    lng: (minLng + maxLng) / 2,
    lat: (minLat + maxLat) / 2,
  };
}

function circleRing(lng: number, lat: number, radiusM: number, steps = 24, ccw = true): number[][] {
  const dLat = radiusM / 111320;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLng = radiusM / (111320 * cosLat);
  const ring: number[][] = [];
  for (let i = 0; i < steps; i++) {
    const angle = (2 * Math.PI * (ccw ? i : steps - i)) / steps;
    ring.push([
      Number((lng + dLng * Math.cos(angle)).toFixed(6)),
      Number((lat + dLat * Math.sin(angle)).toFixed(6)),
    ]);
  }
  ring.push([...ring[0]]);
  return ring;
}

function circlePolygon(lng: number, lat: number, radiusM: number): GeoJsonGeometry {
  return {
    type: 'Polygon',
    coordinates: [circleRing(lng, lat, radiusM, 24, true)],
  };
}

function bufferPolygonBbox(geom: GeoJsonGeometry, bufferM: number): GeoJsonGeometry {
  const [minLng, minLat, maxLng, maxLat] = geometryBbox(geom);
  const midLat = (minLat + maxLat) / 2;
  const dLat = bufferM / 111320;
  const dLng = bufferM / (111320 * Math.max(0.1, Math.cos((midLat * Math.PI) / 180)));
  return {
    type: 'Polygon',
    coordinates: [
      [
        [minLng - dLng, minLat - dLat],
        [maxLng + dLng, minLat - dLat],
        [maxLng + dLng, maxLat + dLat],
        [minLng - dLng, maxLat + dLat],
        [minLng - dLng, minLat - dLat],
      ],
    ],
  };
}

function roundNum(v: number | null | undefined, digits = 4): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const factor = Math.pow(10, digits);
  return Math.round(v * factor) / factor;
}

function computeRawStatistics(values: number[], totalObs: number, validPixelCount: number) {
  const n = values.length;
  if (n === 0) {
    return {
      mean: null,
      median: null,
      min: null,
      max: null,
      std_dev: null,
      observation_count: 0,
      missing_observation_count: totalObs,
      total_observation_count: totalObs,
      valid_pixel_count: validPixelCount,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const variance = values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
  return {
    mean: roundNum(mean, 4),
    median: roundNum(median, 4),
    min: roundNum(sorted[0], 4),
    max: roundNum(sorted[n - 1], 4),
    std_dev: roundNum(Math.sqrt(variance), 4),
    observation_count: n,
    missing_observation_count: Math.max(0, totalObs - n),
    total_observation_count: totalObs,
    valid_pixel_count: validPixelCount,
  };
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from Planetary Computer: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

interface ParsedNpy {
  channels: number;
  height: number;
  width: number;
  bandData: Float64Array[];
}

function parseNpyBuffer(buf: Buffer): ParsedNpy {
  if (buf.length < 12 || buf.subarray(0, 6).toString('latin1') !== '\x93NUMPY') {
    throw new Error('Invalid NumPy array response from raster service.');
  }
  const major = buf.readUInt8(6);
  const headerLen = major === 1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8);
  const dataOffset = (major === 1 ? 10 : 12) + headerLen;
  const header = buf.subarray(major === 1 ? 10 : 12, dataOffset).toString('latin1');

  const descrMatch = header.match(/'descr':\s*'([^']+)'/);
  const shapeMatch = header.match(/'shape':\s*\(([^)]+)\)/);
  if (!descrMatch || !shapeMatch) {
    throw new Error('Malformed NumPy header metadata.');
  }

  const descr = descrMatch[1];
  const dims = shapeMatch[1]
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (dims.length !== 3) {
    throw new Error(`Unexpected raster shape dimensions: ${dims.join('x')}`);
  }

  const [channels, height, width] = dims;
  const bandSize = height * width;
  const littleEndian = !descr.startsWith('>');
  const dtypeCode = descr.slice(1);

  const readAt = (bytePos: number): number => {
    switch (dtypeCode) {
      case 'u1':
        return buf.readUInt8(bytePos);
      case 'i1':
        return buf.readInt8(bytePos);
      case 'u2':
        return littleEndian ? buf.readUInt16LE(bytePos) : buf.readUInt16BE(bytePos);
      case 'i2':
        return littleEndian ? buf.readInt16LE(bytePos) : buf.readInt16BE(bytePos);
      case 'u4':
        return littleEndian ? buf.readUInt32LE(bytePos) : buf.readUInt32BE(bytePos);
      case 'i4':
        return littleEndian ? buf.readInt32LE(bytePos) : buf.readInt32BE(bytePos);
      case 'f4':
        return littleEndian ? buf.readFloatLE(bytePos) : buf.readFloatBE(bytePos);
      case 'f8':
        return littleEndian ? buf.readDoubleLE(bytePos) : buf.readDoubleBE(bytePos);
      default:
        throw new Error(`Unsupported NumPy dtype: ${descr}`);
    }
  };

  const elemBytes =
    dtypeCode.endsWith('1') ? 1 : dtypeCode.endsWith('2') ? 2 : dtypeCode.endsWith('4') ? 4 : 8;

  const bandData: Float64Array[] = [];
  for (let c = 0; c < channels; c++) {
    const arr = new Float64Array(bandSize);
    const channelStart = dataOffset + c * bandSize * elemBytes;
    for (let i = 0; i < bandSize; i++) {
      arr[i] = readAt(channelStart + i * elemBytes);
    }
    bandData.push(arr);
  }

  return { channels, height, width, bandData };
}

async function fetchCollectionCropNpy(
  collection: string,
  itemId: string,
  geom: GeoJsonGeometry,
  assets: string[],
  maxSize: number
): Promise<ParsedNpy> {
  const params = new URLSearchParams({
    collection,
    item: itemId,
    dst_crs: 'EPSG:4326',
    max_size: String(maxSize),
  });
  for (const asset of assets) {
    params.append('assets', asset);
  }

  const res = await fetch(`${PC_DATA_URL}/item/crop.npy?${params.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'Feature', properties: {}, geometry: geom }),
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from crop.npy: ${txt.slice(0, 180)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return parseNpyBuffer(buf);
}

async function fetchCropNpy(
  itemId: string,
  geom: GeoJsonGeometry,
  assets: string[],
  maxSize: number
): Promise<ParsedNpy> {
  return fetchCollectionCropNpy(S2_COLLECTION, itemId, geom, assets, maxSize);
}

async function searchSentinel2Items(
  geom: GeoJsonGeometry,
  startDate: string,
  endDate: string
): Promise<StacFeature[]> {
  const c = geometryCentroid(geom);
  const qLng = Number(c.lng.toFixed(3));
  const qLat = Number(c.lat.toFixed(3));
  const searchPoint: GeoJsonGeometry = {
    type: 'Point',
    coordinates: [qLng, qLat],
  };

  const cacheKey = `stac:${qLng}:${qLat}:${geom.type === 'Polygon' || geom.type === 'MultiPolygon' ? JSON.stringify(geometryBbox(geom).map((v) => Number(v.toFixed(3)))) : 'pt'}:${startDate}:${endDate}`;

  return coalesceInflight<StacFeature[]>(cacheKey, async () => {
    const features: StacFeature[] = [];
    let nextBody: Record<string, unknown> | null = {
      collections: [S2_COLLECTION],
      intersects: geom.type === 'Polygon' || geom.type === 'MultiPolygon' ? geom : searchPoint,
      datetime: `${startDate}T00:00:00Z/${endDate}T23:59:59Z`,
      limit: 1000,
    };

    interface StacSearchResp {
      features?: StacFeature[];
      links?: Array<{ rel?: string; body?: Record<string, unknown>; method?: string }>;
    }

    let pages = 0;
    while (nextBody && pages < 3) {
      pages += 1;
      const data: StacSearchResp = await fetchJson<StacSearchResp>(
        `${PC_STAC_URL}/search`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nextBody),
        },
        18000
      );

      if (Array.isArray(data.features)) {
        features.push(...data.features);
      }

      const nextLink = data.links?.find(
        (l: { rel?: string; body?: Record<string, unknown> }) => l.rel === 'next' && l.body
      );
      nextBody = nextLink?.body ?? null;
    }

    return features;
  });
}

function getBaselineOffset(feature: StacFeature): number {
  const raw = String(feature.properties?.['s2:processing_baseline'] || '0');
  const num = parseFloat(raw);
  return !Number.isNaN(num) && num >= 4.0 ? 1000 : 0;
}

function isClearScl(sclRaw: number): boolean {
  const scl = Math.round(sclRaw);
  return scl === 4 || scl === 5 || scl === 6;
}

function normReflectance(raw: number | null, offset: number): number | null {
  if (raw === null || !Number.isFinite(raw)) return null;
  return Math.max(0, raw - offset);
}

function computeNormalizedDiff(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  const denom = a + b;
  if (denom === 0) return null;
  const val = (a - b) / denom;
  if (!Number.isFinite(val) || val < -1 || val > 1) return null;
  return val;
}

function computeIndicesFromBands(
  b04Raw: number | null,
  b08Raw: number | null,
  b03Raw: number | null,
  b11Raw: number | null,
  b12Raw: number | null,
  offset: number
) {
  const b04 = normReflectance(b04Raw, offset);
  const b08 = normReflectance(b08Raw, offset);
  const b03 = normReflectance(b03Raw, offset);
  const b11 = normReflectance(b11Raw, offset);
  const b12 = normReflectance(b12Raw, offset);

  return {
    NDVI: roundNum(computeNormalizedDiff(b08, b04), 4),
    NDWI: roundNum(computeNormalizedDiff(b03, b08), 4),
    NSMI: roundNum(computeNormalizedDiff(b11, b12), 4),
  };
}

function getItemDate(f: StacFeature): string {
  const dt = String(f.properties?.datetime || '');
  return dt.slice(0, 10);
}

function getItemCloud(f: StacFeature): number {
  const c = Number(f.properties?.['eo:cloud_cover']);
  return Number.isFinite(c) ? c : 100;
}

function deduplicateByDate(items: StacFeature[]): StacFeature[] {
  const byDate = new Map<string, StacFeature>();
  for (const item of items) {
    const date = getItemDate(item);
    if (!date) continue;
    const existing = byDate.get(date);
    if (!existing || getItemCloud(item) < getItemCloud(existing)) {
      byDate.set(date, item);
    }
  }
  return Array.from(byDate.values()).sort((a, b) => getItemDate(a).localeCompare(getItemDate(b)));
}

function downsampleEvenly<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount) return items;
  const out: T[] = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.floor((i * (items.length - 1)) / (maxCount - 1));
    out.push(items[idx]);
  }
  return out;
}

function selectCompositeScenes(passing: StacFeature[], maxScenes = 8): StacFeature[] {
  const sorted = [...passing].sort((a, b) => {
    const diff = getItemCloud(a) - getItemCloud(b);
    return diff !== 0 ? diff : getItemDate(b).localeCompare(getItemDate(a));
  });
  return sorted.slice(0, maxScenes);
}

async function samplePointScene(item: StacFeature, lng: number, lat: number) {
  const cacheKey = `pt:${item.id}:${lng.toFixed(5)}:${lat.toFixed(5)}`;
  return coalesceInflight(cacheKey, async () => {
    const url = `${PC_DATA_URL}/item/point/${lng},${lat}?collection=${S2_COLLECTION}&item=${encodeURIComponent(
      item.id
    )}&assets=B04&assets=B08&assets=B03&assets=B11&assets=B12&assets=SCL`;

    const resp = await fetchJson<{ values?: Array<number | null> }>(url, undefined, 12000);
    const vals = resp.values || [];
    const [b04 = null, b08 = null, b03 = null, b11 = null, b12 = null, sclRaw = null] = vals;
    const scl = sclRaw !== null && Number.isFinite(sclRaw) ? Math.round(sclRaw) : null;
    const clearScl = scl !== null && isClearScl(scl);

    if (!clearScl) {
      return { NDVI: null, NDWI: null, NSMI: null, scl, valid: false };
    }

    const indices = computeIndicesFromBands(b04, b08, b03, b11, b12, getBaselineOffset(item));
    const valid = indices.NDVI !== null || indices.NDWI !== null || indices.NSMI !== null;
    return { ...indices, scl, valid };
  });
}

/**
 * Pixel-level SCL cloud masking over polygon AOIs via crop.npy.
 * Strictly masks out non-clear pixels (SCL not in {4, 5, 6}) before
 * computing per-pixel NDVI, NDWI, NSMI, and water persistence.
 */
async function samplePolygonScene(item: StacFeature, geom: GeoJsonGeometry) {
  const cacheKey = `poly_scl_v2:${item.id}:${JSON.stringify(geom)}`;
  const cached = getCached<{
    NDVI: number | null;
    NDWI: number | null;
    NSMI: number | null;
    px10: number;
    px20: number;
    valid: boolean;
    waterPct: number | null;
  }>(cacheKey);
  if (cached) return cached;

  const npy = await fetchCropNpy(item.id, geom, ['B04', 'B08', 'B03', 'B11', 'B12', 'SCL'], 192);
  if (npy.bandData.length < 7) {
    throw new Error('Incomplete band array returned from crop.npy');
  }

  const [b04Arr, b08Arr, b03Arr, b11Arr, b12Arr, sclArr, maskArr] = npy.bandData;
  const offset = getBaselineOffset(item);
  const totalPixels = npy.height * npy.width;

  let aoiPixels = 0;
  let clearPixels = 0;
  let waterPixels = 0;
  let ndviSum = 0;
  let ndviCount = 0;
  let ndwiSum = 0;
  let ndwiCount = 0;
  let nsmiSum = 0;
  let nsmiCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    if (maskArr[i] <= 0) continue;
    aoiPixels += 1;

    const scl = Math.round(sclArr[i]);
    if (!isClearScl(scl)) continue;
    clearPixels += 1;

    const b04 = normReflectance(b04Arr[i], offset);
    const b08 = normReflectance(b08Arr[i], offset);
    const b03 = normReflectance(b03Arr[i], offset);
    const b11 = normReflectance(b11Arr[i], offset);
    const b12 = normReflectance(b12Arr[i], offset);

    const ndvi = computeNormalizedDiff(b08, b04);
    const ndwi = computeNormalizedDiff(b03, b08);
    const nsmi = computeNormalizedDiff(b11, b12);

    if (ndvi !== null) {
      ndviSum += ndvi;
      ndviCount += 1;
    }
    if (ndwi !== null) {
      ndwiSum += ndwi;
      ndwiCount += 1;
      if (scl === 6 && ndwi > 0) {
        waterPixels += 1;
      }
    } else if (scl === 6) {
      waterPixels += 1;
    }
    if (nsmi !== null) {
      nsmiSum += nsmi;
      nsmiCount += 1;
    }
  }

  const clearFrac = aoiPixels > 0 ? clearPixels / aoiPixels : 0;
  if (clearPixels === 0 || clearFrac < 0.1) {
    const emptyOut = {
      NDVI: null,
      NDWI: null,
      NSMI: null,
      px10: 0,
      px20: 0,
      valid: false,
      waterPct: null,
    };
    setCached(cacheKey, emptyOut);
    return emptyOut;
  }

  const ndviMean = ndviCount > 0 ? roundNum(ndviSum / ndviCount, 4) : null;
  const ndwiMean = ndwiCount > 0 ? roundNum(ndwiSum / ndwiCount, 4) : null;
  const nsmiMean = nsmiCount > 0 ? roundNum(nsmiSum / nsmiCount, 4) : null;
  const waterPct = roundNum((waterPixels / clearPixels) * 100, 2);

  const out = {
    NDVI: ndviMean,
    NDWI: ndwiMean,
    NSMI: nsmiMean,
    px10: Math.max(ndviCount, ndwiCount),
    px20: nsmiCount,
    valid: ndviMean !== null || ndwiMean !== null || nsmiMean !== null,
    waterPct,
  };
  setCached(cacheKey, out);
  return out;
}

interface StatEntry {
  min?: number;
  max?: number;
  mean?: number;
  median?: number;
  count?: number;
  histogram?: [number[], number[]];
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function samplePaletteRgb(val: number, min: number, max: number, paletteHex: string[]): [number, number, number] {
  if (!paletteHex.length) return [120, 120, 120];
  const t = Math.max(0, Math.min(1, (val - min) / Math.max(1e-6, max - min)));
  const scaled = t * (paletteHex.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c0 = hexToRgb(paletteHex[idx]);
  const c1 = hexToRgb(paletteHex[Math.min(paletteHex.length - 1, idx + 1)]);
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac),
  ];
}

function encodeCompositePngDataUrl(artifact: CompositeArtifact): string | null {
  const { width, height, bands, raster, indexType } = artifact;
  if (!width || !height || raster.length === 0) return null;

  const stride = width * 4 + 1;
  const rawScanlines = Buffer.alloc(height * stride);
  const vegColorMap = new Map(VEGETATION_CLASSES.map((c) => [c.code, c.rgb]));
  const wcColorMap = new Map(WORLDCOVER_CLASSES.map((c) => [c.code, c.rgb]));
  const meta = INDEX_METADATA[indexType];

  for (let py = 0; py < height; py++) {
    const rowStart = py * stride;
    rawScanlines[rowStart] = 0; // filter type 0
    for (let px = 0; px < width; px++) {
      const idx = py * width + px;
      const outOff = rowStart + 1 + px * 4;

      if (indexType === 'TRUE_COLOR' && bands === 3) {
        const b4 = raster[idx * 3];
        const b3 = raster[idx * 3 + 1];
        const b2 = raster[idx * 3 + 2];
        if (b4 <= NODATA_SENTINEL + 1 || !Number.isFinite(b4)) {
          rawScanlines[outOff + 3] = 0;
          continue;
        }
        rawScanlines[outOff] = Math.max(0, Math.min(255, Math.round((b4 / 3000) * 255)));
        rawScanlines[outOff + 1] = Math.max(0, Math.min(255, Math.round((b3 / 3000) * 255)));
        rawScanlines[outOff + 2] = Math.max(0, Math.min(255, Math.round((b2 / 3000) * 255)));
        rawScanlines[outOff + 3] = 255;
        continue;
      }

      const v = raster[idx];
      if (v <= NODATA_SENTINEL + 1 || !Number.isFinite(v)) {
        rawScanlines[outOff + 3] = 0;
        continue;
      }

      let rgb: [number, number, number] = [148, 163, 184];
      if (indexType === 'VEGETATION_CLASS') {
        rgb = vegColorMap.get(Math.round(v)) || [148, 163, 184];
      } else if (indexType === 'LAND_USE') {
        rgb = wcColorMap.get(Math.round(v)) || [148, 163, 184];
      } else if (meta?.vis_params?.palette) {
        rgb = samplePaletteRgb(
          v,
          meta.vis_params.min ?? -0.2,
          meta.vis_params.max ?? 0.9,
          meta.vis_params.palette
        );
      }

      rawScanlines[outOff] = rgb[0];
      rawScanlines[outOff + 1] = rgb[1];
      rawScanlines[outOff + 2] = rgb[2];
      rawScanlines[outOff + 3] = 255;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // RGBA
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);

  const idat = zlib.deflateSync(rawScanlines, { level: 6 });
  const pngBuf = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${pngBuf.toString('base64')}`;
}

interface ClassBreakdownItem {
  code: number;
  label: string;
  color: string;
  range?: string;
  pct: number;
  pixel_count: number;
}

interface CompositeArtifact {
  emptyPeriod: boolean;
  indexType: string;
  passingCount: number;
  totalSceneCount: number;
  effectiveScale: number;
  nativeScale: number;
  width: number;
  height: number;
  bands: number;
  bbox: [number, number, number, number];
  raster: Float32Array;
  stats: ReturnType<typeof computeRawStatistics>;
  acquisitionDates: string[];
  sceneIds: string[];
  classBreakdown?: ClassBreakdownItem[];
  worldcoverItemId?: string | null;
}

const NODATA_SENTINEL = -9999;

function computeMedianValue(arr: number[]): number {
  arr.sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

function classifyNdviValue(ndvi: number): number {
  if (ndvi < 0) return 1;
  if (ndvi < 0.2) return 2;
  if (ndvi < 0.4) return 3;
  if (ndvi < 0.6) return 4;
  return 5;
}

/**
 * Shared SCL-masked multi-scene temporal median composite builder used by
 * /api/composite, /api/composite/raster, and /api/download/geotiff so tile visuals,
 * composite summary, classification breakdowns, PNG renders, and GeoTIFF exports
 * are guaranteed consistent at pixel level.
 */
async function buildCompositeArtifact(options: {
  normGeom: GeoJsonGeometry;
  polyGeom: GeoJsonGeometry;
  startDate: string;
  endDate: string;
  maxCloud: number;
  indexType: string;
  requestedScale: number;
  rawItems?: StacFeature[];
}): Promise<CompositeArtifact> {
  const { normGeom, polyGeom, startDate, endDate, maxCloud, indexType, requestedScale } = options;
  const meta = INDEX_METADATA[indexType];
  const nativeScale = meta.native_resolution_m;

  const { widthM, heightM } = estimateBboxSpanMeters(polyGeom);
  const maxDimPx = 384;
  const minSafeScale = Math.max(nativeScale, Math.ceil(Math.max(widthM, heightM) / maxDimPx));
  const effectiveScale = Math.max(requestedScale, minSafeScale);
  const targetMaxSize = Math.max(64, Math.min(maxDimPx, Math.ceil(Math.max(widthM, heightM) / effectiveScale)));
  const bbox = geometryBbox(polyGeom);

  if (indexType === 'LAND_USE') {
    const stac = await fetchJson<{ features?: StacFeature[] }>(
      `${PC_STAC_URL}/search`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collections: [WORLDCOVER_COLLECTION],
          intersects: polyGeom,
          limit: 1,
        }),
      },
      15000
    );
    const wcItem = stac.features?.[0];
    if (!wcItem) {
      return {
        emptyPeriod: true,
        indexType,
        passingCount: 0,
        totalSceneCount: 0,
        effectiveScale,
        nativeScale,
        width: 0,
        height: 0,
        bands: 1,
        bbox,
        raster: new Float32Array(0),
        stats: computeRawStatistics([], 0, 0),
        acquisitionDates: [],
        sceneIds: [],
        classBreakdown: [],
        worldcoverItemId: null,
      };
    }

    const npy = await fetchCollectionCropNpy(
      WORLDCOVER_COLLECTION,
      wcItem.id,
      polyGeom,
      ['map'],
      targetMaxSize
    );
    const codeArr = npy.bandData[0];
    const maskArr = npy.bandData[1];
    const width = npy.width;
    const height = npy.height;
    const numPixels = width * height;
    const raster = new Float32Array(numPixels);
    raster.fill(NODATA_SENTINEL);

    const counts = new Map<number, number>();
    const validCodes: number[] = [];

    for (let i = 0; i < numPixels; i++) {
      if (maskArr && maskArr[i] <= 0) continue;
      const code = Math.round(codeArr[i]);
      if (!Number.isFinite(code) || code <= 0) continue;
      raster[i] = code;
      validCodes.push(code);
      counts.set(code, (counts.get(code) || 0) + 1);
    }

    const validTotal = validCodes.length || 1;
    const wcLookup = new Map(WORLDCOVER_CLASSES.map((c) => [c.code, c]));
    const classBreakdown: ClassBreakdownItem[] = Array.from(counts.entries())
      .map(([code, pxCount]) => {
        const def = wcLookup.get(code);
        return {
          code,
          label: def?.label || `Class ${code}`,
          color: def?.color || '#64748b',
          pct: roundNum((pxCount / validTotal) * 100, 2) ?? 0,
          pixel_count: pxCount,
        };
      })
      .sort((a, b) => b.pct - a.pct);

    const wcDate = getItemDate(wcItem) || '2021-01-01';
    return {
      emptyPeriod: validCodes.length === 0,
      indexType,
      passingCount: 1,
      totalSceneCount: 1,
      effectiveScale,
      nativeScale,
      width,
      height,
      bands: 1,
      bbox,
      raster,
      stats: computeRawStatistics(validCodes, 1, validCodes.length),
      acquisitionDates: [wcDate],
      sceneIds: [wcItem.id],
      classBreakdown,
      worldcoverItemId: wcItem.id,
    };
  }

  const rawItems = options.rawItems ?? (await searchSentinel2Items(normGeom, startDate, endDate));
  const uniqueItems = deduplicateByDate(rawItems);
  const totalSceneCount = uniqueItems.length;
  const passing = uniqueItems.filter((i) => getItemCloud(i) <= maxCloud);

  if (passing.length === 0) {
    return {
      emptyPeriod: true,
      indexType,
      passingCount: 0,
      totalSceneCount,
      effectiveScale,
      nativeScale,
      width: 0,
      height: 0,
      bands: indexType === 'TRUE_COLOR' ? 3 : 1,
      bbox,
      raster: new Float32Array(0),
      stats: computeRawStatistics([], totalSceneCount, 0),
      acquisitionDates: [],
      sceneIds: [],
    };
  }

  const scenesToComposite = selectCompositeScenes(passing, 8);
  const neededAssets =
    indexType === 'NDVI' || indexType === 'VEGETATION_CLASS'
      ? ['B04', 'B08', 'SCL']
      : indexType === 'NDWI'
        ? ['B03', 'B08', 'SCL']
        : indexType === 'NSMI'
          ? ['B11', 'B12', 'SCL']
          : ['B04', 'B03', 'B02', 'SCL'];

  const sceneArrays = (
    await mapWithConcurrency(scenesToComposite, 6, async (item) => {
      try {
        const npy = await fetchCropNpy(item.id, polyGeom, neededAssets, targetMaxSize);
        return { item, npy };
      } catch {
        return null;
      }
    })
  ).filter((x): x is { item: StacFeature; npy: ParsedNpy } => Boolean(x));

  const acquisitionDates = Array.from(
    new Set(sceneArrays.map(({ item }) => getItemDate(item)).filter(Boolean))
  ).sort();
  const sceneIds = sceneArrays.map(({ item }) => item.id);

  if (sceneArrays.length === 0) {
    return {
      emptyPeriod: true,
      indexType,
      passingCount: passing.length,
      totalSceneCount,
      effectiveScale,
      nativeScale,
      width: 0,
      height: 0,
      bands: indexType === 'TRUE_COLOR' ? 3 : 1,
      bbox,
      raster: new Float32Array(0),
      stats: computeRawStatistics([], totalSceneCount, 0),
      acquisitionDates: [],
      sceneIds: [],
    };
  }

  const ref = sceneArrays[0].npy;
  const width = ref.width;
  const height = ref.height;
  const numPixels = width * height;
  const bands = indexType === 'TRUE_COLOR' ? 3 : 1;
  const raster = new Float32Array(numPixels * bands);
  raster.fill(NODATA_SENTINEL);

  const validValuesForStats: number[] = [];
  const vegClassCounts = new Map<number, number>();

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idxRef = py * width + px;
      if (indexType === 'TRUE_COLOR') {
        const b4Vals: number[] = [];
        const b3Vals: number[] = [];
        const b2Vals: number[] = [];

        for (const { item, npy } of sceneArrays) {
          const sy = Math.min(npy.height - 1, Math.floor((py * npy.height) / height));
          const sx = Math.min(npy.width - 1, Math.floor((px * npy.width) / width));
          const idx = sy * npy.width + sx;
          const sclArr = npy.bandData[3];
          const alphaMask = npy.bandData[4];
          if (!alphaMask || alphaMask[idx] <= 0) continue;
          if (!isClearScl(sclArr[idx])) continue;

          const offset = getBaselineOffset(item);
          const b04 = normReflectance(npy.bandData[0][idx], offset);
          const b03 = normReflectance(npy.bandData[1][idx], offset);
          const b02 = normReflectance(npy.bandData[2][idx], offset);
          if (b04 !== null && b03 !== null && b02 !== null) {
            b4Vals.push(b04);
            b3Vals.push(b03);
            b2Vals.push(b02);
          }
        }

        if (b4Vals.length > 0) {
          const medB4 = computeMedianValue(b4Vals);
          const medB3 = computeMedianValue(b3Vals);
          const medB2 = computeMedianValue(b2Vals);
          raster[idxRef * 3] = medB4;
          raster[idxRef * 3 + 1] = medB3;
          raster[idxRef * 3 + 2] = medB2;
          validValuesForStats.push(medB4);
        }
      } else {
        const samples: number[] = [];
        for (const { item, npy } of sceneArrays) {
          const sy = Math.min(npy.height - 1, Math.floor((py * npy.height) / height));
          const sx = Math.min(npy.width - 1, Math.floor((px * npy.width) / width));
          const idx = sy * npy.width + sx;
          const sclArr = npy.bandData[2];
          const alphaMask = npy.bandData[3];
          if (!alphaMask || alphaMask[idx] <= 0) continue;
          if (!isClearScl(sclArr[idx])) continue;

          const offset = getBaselineOffset(item);
          const bandA = normReflectance(npy.bandData[0][idx], offset);
          const bandB = normReflectance(npy.bandData[1][idx], offset);
          const val =
            indexType === 'NDVI' || indexType === 'VEGETATION_CLASS'
              ? computeNormalizedDiff(bandB, bandA)
              : computeNormalizedDiff(bandA, bandB);
          if (val !== null) {
            samples.push(val);
          }
        }

        if (samples.length > 0) {
          const med = computeMedianValue(samples);
          if (indexType === 'VEGETATION_CLASS') {
            const clsCode = classifyNdviValue(med);
            raster[idxRef] = clsCode;
            vegClassCounts.set(clsCode, (vegClassCounts.get(clsCode) || 0) + 1);
            validValuesForStats.push(med);
          } else {
            raster[idxRef] = med;
            validValuesForStats.push(med);
          }
        }
      }
    }
  }

  const validPixelCount = validValuesForStats.length;
  if (validPixelCount === 0) {
    return {
      emptyPeriod: true,
      indexType,
      passingCount: passing.length,
      totalSceneCount,
      effectiveScale,
      nativeScale,
      width,
      height,
      bands,
      bbox,
      raster,
      stats: computeRawStatistics([], totalSceneCount, 0),
      acquisitionDates,
      sceneIds,
    };
  }

  let classBreakdown: ClassBreakdownItem[] | undefined;
  if (indexType === 'VEGETATION_CLASS') {
    classBreakdown = VEGETATION_CLASSES.map((def) => {
      const pxCount = vegClassCounts.get(def.code) || 0;
      return {
        code: def.code,
        label: def.label,
        color: def.color,
        range: def.range,
        pct: roundNum((pxCount / validPixelCount) * 100, 2) ?? 0,
        pixel_count: pxCount,
      };
    });
  }

  const sorted = [...validValuesForStats].sort((a, b) => a - b);
  const sum = validValuesForStats.reduce((s, v) => s + v, 0);
  const mean = sum / validPixelCount;
  const mid = Math.floor(validPixelCount / 2);
  const median =
    validPixelCount % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const variance =
    validValuesForStats.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / validPixelCount;

  return {
    emptyPeriod: false,
    indexType,
    passingCount: passing.length,
    totalSceneCount,
    effectiveScale,
    nativeScale,
    width,
    height,
    bands,
    bbox,
    raster,
    acquisitionDates,
    sceneIds,
    classBreakdown,
    stats: {
      mean: roundNum(mean, 4),
      median: roundNum(median, 4),
      min: roundNum(sorted[0], 4),
      max: roundNum(sorted[validPixelCount - 1], 4),
      std_dev: roundNum(Math.sqrt(variance), 4),
      observation_count: passing.length,
      missing_observation_count: Math.max(0, totalSceneCount - passing.length),
      total_observation_count: totalSceneCount,
      valid_pixel_count: validPixelCount,
    },
  };
}

export async function handleHealth(_req: express.Request, res: express.Response) {
  try {
    await fetchJson(`${PC_STAC_URL}/collections/${S2_COLLECTION}`, undefined, 8000);
    res.json({
      status: 'ok',
      earth_engine: 'connected',
      provider: 'planetary-computer-sentinel-2-l2a',
      collection: 'COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 L2A STAC)',
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Satellite service unreachable';
    res.status(503).json({
      status: 'error',
      earth_engine: 'unavailable',
      error: msg,
    });
  }
}

export async function handleTimeseries(req: express.Request, res: express.Response) {
  try {
    const data = req.body || {};
    const point = data.point as { lat?: number; lng?: number } | undefined;
    const rawGeom = data.geometry;
    const startDate = String(data.start_date || '2020-01-01');
    const endDate = String(data.end_date || new Date().toISOString().slice(0, 10));

    const maxCloud = validateMaxCloud(data.max_cloud, 30);
    if (maxCloud === null) {
      res.status(400).json({ success: false, error: 'max_cloud must be between 0 and 100.' });
      return;
    }

    const indexType = validateIndexType(data.index_type ?? 'NDVI');
    if (!indexType) {
      res.status(400).json({ success: false, error: `Unsupported index_type: ${String(data.index_type)}` });
      return;
    }

    const dateCheck = validateDateRange(startDate, endDate);
    if (!dateCheck.valid) {
      res.status(400).json({ success: false, error: dateCheck.error || 'Invalid start_date / end_date range' });
      return;
    }

    let analysisMode: 'point' | 'polygon' = 'point';
    let normGeom: GeoJsonGeometry | null = null;
    let centroid = { lat: 0, lng: 0 };

    if (rawGeom) {
      const geomRes = validateAndNormalizeGeometry(rawGeom);
      if (!geomRes.geometry) {
        res.status(400).json({ success: false, error: geomRes.error || 'Invalid GeoJSON geometry' });
        return;
      }
      normGeom = geomRes.geometry;
      analysisMode = normGeom.type === 'Polygon' || normGeom.type === 'MultiPolygon' ? 'polygon' : 'point';
      centroid = geometryCentroid(normGeom);
    } else if (point && point.lat != null && point.lng != null) {
      const lat = Number(point.lat);
      const lng = Number(point.lng);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        res.status(400).json({ success: false, error: 'Invalid point coordinates (lat must be -90..90, lng -180..180).' });
        return;
      }
      centroid = { lat, lng };
      normGeom = { type: 'Point', coordinates: [lng, lat] };
      analysisMode = 'point';
    } else {
      res.status(400).json({ success: false, error: 'Missing point coordinates or GeoJSON geometry' });
      return;
    }

    const respKey =
      analysisMode === 'polygon'
        ? `ts_resp_v2:poly:${JSON.stringify(normGeom)}:${startDate}:${endDate}:${maxCloud}:${indexType}`
        : `ts_resp_v2:pt:${centroid.lng.toFixed(5)}:${centroid.lat.toFixed(5)}:${startDate}:${endDate}:${maxCloud}:${indexType}`;

    const payload = await coalesceInflight(respKey, async () => {
      const rawItems = await searchSentinel2Items(normGeom!, startDate, endDate);
      const uniqueDateItems = deduplicateByDate(rawItems);

      const passingItems = uniqueDateItems.filter((item) => getItemCloud(item) <= maxCloud);
      const maxSamples = analysisMode === 'polygon' ? 32 : 52;
      const sampledPassingIds = new Set(downsampleEvenly(passingItems, maxSamples).map((i) => i.id));

      const itemsToSample = passingItems.filter((i) => sampledPassingIds.has(i.id));
      const sampledMap = new Map<
        string,
        { NDVI: number | null; NDWI: number | null; NSMI: number | null; valid: boolean; px10: number; px20: number }
      >();

      const concurrency = analysisMode === 'polygon' ? 10 : 20;
      await mapWithConcurrency(itemsToSample, concurrency, async (item) => {
        try {
          if (analysisMode === 'polygon' && normGeom) {
            const polyStats = await samplePolygonScene(item, normGeom);
            sampledMap.set(item.id, {
              NDVI: polyStats.NDVI,
              NDWI: polyStats.NDWI,
              NSMI: polyStats.NSMI,
              valid: polyStats.valid,
              px10: polyStats.px10,
              px20: polyStats.px20,
            });
          } else {
            const ptStats = await samplePointScene(item, centroid.lng, centroid.lat);
            sampledMap.set(item.id, {
              NDVI: ptStats.NDVI,
              NDWI: ptStats.NDWI,
              NSMI: ptStats.NSMI,
              valid: ptStats.valid,
              px10: ptStats.valid ? 1 : 0,
              px20: ptStats.valid ? 1 : 0,
            });
          }
        } catch {
          sampledMap.set(item.id, {
            NDVI: null,
            NDWI: null,
            NSMI: null,
            valid: false,
            px10: 0,
            px20: 0,
          });
        }
      });

      const series = uniqueDateItems
        .filter((item) => getItemCloud(item) > maxCloud || sampledPassingIds.has(item.id))
        .map((item) => {
          const dateStr = getItemDate(item);
          const cloudPct = roundNum(getItemCloud(item), 2);
          const passesCloud = getItemCloud(item) <= maxCloud;

          if (!passesCloud) {
            return {
              date: dateStr,
              scene_id: item.id,
              NDVI: null,
              NDWI: null,
              NSMI: null,
              valid: false,
              masked: true,
              cloud_pct: cloudPct,
              valid_pixel_count: 0,
              valid_pixel_count_10m: 0,
              valid_pixel_count_20m: 0,
              mask_reason: `Excluded: CLOUDY_PIXEL_PERCENTAGE (${cloudPct}%) > ${maxCloud}%`,
            };
          }

          const measured = sampledMap.get(item.id);
          const isValid = Boolean(measured?.valid);
          const px10 = measured?.px10 ?? 0;
          const px20 = measured?.px20 ?? 0;

          return {
            date: dateStr,
            scene_id: item.id,
            NDVI: isValid ? measured!.NDVI : null,
            NDWI: isValid ? measured!.NDWI : null,
            NSMI: isValid ? measured!.NSMI : null,
            valid: isValid,
            masked: !isValid,
            cloud_pct: cloudPct,
            valid_pixel_count: indexType !== 'NSMI' ? px10 : px20,
            valid_pixel_count_10m: px10,
            valid_pixel_count_20m: px20,
            mask_reason: isValid ? null : 'Masked: 0 valid clear SCL (4,5,6) pixels in AOI',
          };
        });

      const ndviVals = series.map((r) => r.NDVI).filter((v): v is number => v !== null);
      const ndwiVals = series.map((r) => r.NDWI).filter((v): v is number => v !== null);
      const nsmiVals = series.map((r) => r.NSMI).filter((v): v is number => v !== null);

      const totalObs = series.length;
      const sumPx10 = series.reduce((s, r) => s + (r.valid ? r.valid_pixel_count_10m : 0), 0);
      const sumPx20 = series.reduce((s, r) => s + (r.valid ? r.valid_pixel_count_20m : 0), 0);

      const ndviStats = computeRawStatistics(ndviVals, totalObs, sumPx10);
      const ndwiStats = computeRawStatistics(ndwiVals, totalObs, sumPx10);
      const nsmiStats = computeRawStatistics(nsmiVals, totalObs, sumPx20);

      const primaryStats =
        indexType === 'NDWI' ? ndwiStats : indexType === 'NSMI' ? nsmiStats : ndviStats;

      return {
        success: true,
        mode: analysisMode,
        data: series,
        count: totalObs,
        valid_count: primaryStats.observation_count,
        masked_count: primaryStats.missing_observation_count,
        empty_period: primaryStats.observation_count === 0,
        point: point || null,
        geometry: normGeom,
        max_cloud: maxCloud,
        stats: primaryStats,
        ndvi_stats: ndviStats,
        ndwi_stats: ndwiStats,
        nsmi_stats: nsmiStats,
        pipeline: {
          collection: 'COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 L2A)',
          cloud_masking: ['eo:cloud_cover', 'pixel-level SCL (retain 4, 5, 6)'],
          resolutions_m: { NDVI: 10, NDWI: 10, NSMI: 20 },
          raw_values_preserved: true,
          smoothing: 'none (raw Sentinel-2 acquisition observations preserved)',
          exclusive_end_date_handled: true,
        },
      };
    });

    res.json(payload);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Satellite time series query failed';
    res.status(502).json({ success: false, error: msg });
  }
}

export async function handleComposite(req: express.Request, res: express.Response) {
  try {
    const data = req.body || {};
    const geomCheck = validateAndNormalizeGeometry(data.geometry);
    if (!geomCheck.geometry) {
      res.status(400).json({ success: false, error: geomCheck.error || 'Missing or invalid GeoJSON geometry' });
      return;
    }
    const normGeom = geomCheck.geometry;

    const startDate = String(data.start_date || '2020-01-01');
    const endDate = String(data.end_date || new Date().toISOString().slice(0, 10));
    const dateCheck = validateDateRange(startDate, endDate);
    if (!dateCheck.valid) {
      res.status(400).json({ success: false, error: dateCheck.error || 'Invalid start_date / end_date range' });
      return;
    }

    const maxCloud = validateMaxCloud(data.max_cloud, 30);
    if (maxCloud === null) {
      res.status(400).json({ success: false, error: 'max_cloud must be between 0 and 100.' });
      return;
    }

    const indexType = validateIndexType(data.index_type ?? 'NDVI');
    if (!indexType) {
      res.status(400).json({ success: false, error: `Unsupported index_type: ${String(data.index_type)}` });
      return;
    }
    const meta = INDEX_METADATA[indexType];

    const validatedScale = validateScale(data.scale, meta.native_resolution_m);
    if (validatedScale === null) {
      res.status(400).json({ success: false, error: 'scale must be between 10 and 1000 meters.' });
      return;
    }
    const requestedScale =
      indexType === 'NSMI' ? Math.max(meta.native_resolution_m, validatedScale) : validatedScale;

    const compKey = `comp_resp_v3:${JSON.stringify(normGeom)}:${startDate}:${endDate}:${maxCloud}:${indexType}:${requestedScale}`;
    const payload = await coalesceInflight(compKey, async () => {
      const polyGeom =
        normGeom.type === 'Polygon' || normGeom.type === 'MultiPolygon'
          ? normGeom
          : bufferPolygonBbox(normGeom, 500);

      let rawItems: StacFeature[] | undefined;
      let mosaicId: string | null = null;

      if (indexType !== 'LAND_USE') {
        const mosaicPayload = {
          collections: [S2_COLLECTION],
          intersects: polyGeom,
          datetime: `${startDate}T00:00:00Z/${endDate}T23:59:59Z`,
          'filter-lang': 'cql2-json',
          filter: {
            op: '<=',
            args: [{ property: 'eo:cloud_cover' }, maxCloud],
          },
        };

        const [items, mosaicRes] = await Promise.all([
          searchSentinel2Items(normGeom, startDate, endDate),
          fetchJson<{ id: string }>(
            `${PC_DATA_URL}/mosaic/register`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(mosaicPayload),
            },
            15000
          ),
        ]);
        rawItems = items;
        mosaicId = mosaicRes.id;
      }

      const artifact = await buildCompositeArtifact({
        normGeom,
        polyGeom,
        startDate,
        endDate,
        maxCloud,
        indexType,
        requestedScale,
        rawItems,
      });

      if (artifact.emptyPeriod) {
        return {
          success: true,
          index_type: indexType,
          empty_period: true,
          image_count: artifact.passingCount,
          total_scene_count: artifact.totalSceneCount,
          tile_url: null,
          vis_params: null,
          date_range: `${startDate} to ${endDate}`,
          max_cloud: maxCloud,
          scale: artifact.effectiveScale,
          native_resolution_m: meta.native_resolution_m,
          download_url: null,
          stats: artifact.stats,
          acquisition_dates: artifact.acquisitionDates,
          scene_ids: artifact.sceneIds,
          class_breakdown: artifact.classBreakdown || null,
          bbox: artifact.bbox,
          raster_preview: null,
          pipeline: {
            collection:
              indexType === 'LAND_USE'
                ? 'ESA/WorldCover/v200'
                : 'COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 L2A)',
            cloud_masking:
              indexType === 'LAND_USE'
                ? ['ESA WorldCover pre-classified 10m map']
                : ['eo:cloud_cover', 'pixel-level SCL (retain 4, 5, 6)'],
            formula: meta.formula,
            native_resolution_m: meta.native_resolution_m,
            reducer: indexType === 'LAND_USE' ? 'modal land cover class' : 'temporal median (SCL-masked)',
            exclusive_end_date_handled: true,
          },
        };
      }

      let tileUrl: string | null = null;
      if (indexType === 'LAND_USE' && artifact.worldcoverItemId) {
        const wcParams = new URLSearchParams({
          collection: WORLDCOVER_COLLECTION,
          item: artifact.worldcoverItemId,
          assets: 'map',
        });
        tileUrl = `${PC_DATA_URL}/item/tiles/WebMercatorQuad/{z}/{x}/{y}?${wcParams.toString()}`;
      } else if (mosaicId) {
        const tileParams = new URLSearchParams({ collection: S2_COLLECTION });
        if (indexType === 'NDVI' || indexType === 'VEGETATION_CLASS') {
          tileParams.set('expression', '(B08-B04)/(B08+B04)');
          tileParams.set('asset_as_band', 'true');
          tileParams.set('rescale', '-0.2,0.9');
          tileParams.set('colormap_name', 'rdylgn');
        } else if (indexType === 'NDWI') {
          tileParams.set('expression', '(B03-B08)/(B03+B08)');
          tileParams.set('asset_as_band', 'true');
          tileParams.set('rescale', '-0.5,0.6');
          tileParams.set('colormap_name', 'ylgnbu');
        } else if (indexType === 'NSMI') {
          tileParams.set('expression', '(B11-B12)/(B11+B12)');
          tileParams.set('asset_as_band', 'true');
          tileParams.set('rescale', '-0.2,0.85');
          tileParams.set('colormap_name', 'viridis');
        } else {
          tileParams.set('assets', 'visual');
        }
        tileUrl = `${PC_DATA_URL}/mosaic/${mosaicId}/tiles/WebMercatorQuad/{z}/{x}/{y}?${tileParams.toString()}`;
      }

      const dlParams = new URLSearchParams({
        index: indexType,
        start_date: startDate,
        end_date: endDate,
        max_cloud: String(maxCloud),
        scale: String(artifact.effectiveScale),
        geometry: JSON.stringify(normGeom),
      });

      const pngDataUrl = encodeCompositePngDataUrl(artifact);

      return {
        success: true,
        index_type: indexType,
        empty_period: false,
        image_count: artifact.passingCount,
        total_scene_count: artifact.totalSceneCount,
        tile_url: tileUrl,
        vis_params: meta.vis_params,
        date_range: `${startDate} to ${endDate}`,
        max_cloud: maxCloud,
        scale: artifact.effectiveScale,
        native_resolution_m: meta.native_resolution_m,
        download_url: `/api/download/geotiff?${dlParams.toString()}`,
        stats: artifact.stats,
        acquisition_dates: artifact.acquisitionDates,
        scene_ids: artifact.sceneIds,
        class_breakdown: artifact.classBreakdown || null,
        bbox: artifact.bbox,
        raster_preview: pngDataUrl
          ? {
              data_url: pngDataUrl,
              width: artifact.width,
              height: artifact.height,
              bbox: artifact.bbox,
            }
          : null,
        pipeline: {
          collection:
            indexType === 'LAND_USE'
              ? 'ESA/WorldCover/v200'
              : 'COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 L2A)',
          cloud_masking:
            indexType === 'LAND_USE'
              ? ['ESA WorldCover pre-classified 10m map']
              : ['eo:cloud_cover', 'pixel-level SCL (retain 4, 5, 6)'],
          formula: meta.formula,
          native_resolution_m: meta.native_resolution_m,
          reducer: indexType === 'LAND_USE' ? 'modal land cover class' : 'temporal median (SCL-masked)',
          exclusive_end_date_handled: true,
        },
      };
    });

    res.json(payload);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Composite generation failed';
    res.status(502).json({ success: false, error: msg });
  }
}

export async function handleDownloadGeoTiff(req: express.Request, res: express.Response) {
  try {
    const body = req.body || {};
    const indexType = validateIndexType(req.query.index || body.index_type || 'NDVI');
    if (!indexType) {
      res.status(400).json({ success: false, error: `Unsupported index_type: ${String(req.query.index || body.index_type)}` });
      return;
    }

    const startDate = String(req.query.start_date || body.start_date || '2020-01-01');
    const endDate = String(req.query.end_date || body.end_date || '2020-12-31');
    const dateCheck = validateDateRange(startDate, endDate);
    if (!dateCheck.valid) {
      res.status(400).json({ success: false, error: dateCheck.error || 'Invalid date range' });
      return;
    }

    const maxCloud = validateMaxCloud(req.query.max_cloud ?? body.max_cloud, 30);
    if (maxCloud === null) {
      res.status(400).json({ success: false, error: 'max_cloud must be between 0 and 100.' });
      return;
    }

    let rawGeomInput: unknown = req.query.geometry || body.geometry;
    if (!rawGeomInput) {
      const { min_lng, min_lat, max_lng, max_lat } = req.query;
      if (min_lng != null && min_lat != null && max_lng != null && max_lat != null) {
        const minLngN = Number(min_lng);
        const minLatN = Number(min_lat);
        const maxLngN = Number(max_lng);
        const maxLatN = Number(max_lat);
        if (![minLngN, minLatN, maxLngN, maxLatN].every(Number.isFinite)) {
          res.status(400).json({ success: false, error: 'Invalid bounding box coordinates.' });
          return;
        }
        rawGeomInput = {
          type: 'Polygon',
          coordinates: [
            [
              [minLngN, minLatN],
              [minLngN, maxLatN],
              [maxLngN, maxLatN],
              [maxLngN, minLatN],
              [minLngN, minLatN],
            ],
          ],
        };
      }
    }

    const geomCheck = validateAndNormalizeGeometry(rawGeomInput);
    if (!geomCheck.geometry) {
      res.status(400).json({ success: false, error: geomCheck.error || 'Missing or invalid AOI geometry' });
      return;
    }
    const normGeom = geomCheck.geometry;

    const meta = INDEX_METADATA[indexType];
    const validatedScale = validateScale(req.query.scale ?? body.scale, meta.native_resolution_m);
    if (validatedScale === null) {
      res.status(400).json({ success: false, error: 'scale must be between 10 and 1000 meters.' });
      return;
    }
    const requestedScale =
      indexType === 'NSMI' ? Math.max(meta.native_resolution_m, validatedScale) : validatedScale;

    const polyGeom =
      normGeom.type === 'Polygon' || normGeom.type === 'MultiPolygon'
        ? normGeom
        : bufferPolygonBbox(normGeom, 500);

    const artifact = await buildCompositeArtifact({
      normGeom,
      polyGeom,
      startDate,
      endDate,
      maxCloud,
      indexType,
      requestedScale,
    });

    if (artifact.emptyPeriod || (artifact.stats.valid_pixel_count ?? 0) === 0) {
      res.status(404).json({
        success: false,
        error: `No unmasked clear SCL (4,5,6) Sentinel-2 pixels found between ${startDate} and ${endDate} at <= ${maxCloud}% cloud cover.`,
      });
      return;
    }

    const tifBuf = encodeFloat32GeoTiff({
      width: artifact.width,
      height: artifact.height,
      bands: artifact.bands,
      data: artifact.raster,
      bbox: artifact.bbox,
      nodataValue: NODATA_SENTINEL,
    });

    if (tifBuf.length > MAX_GEOTIFF_BYTES) {
      res.status(413).json({
        success: false,
        error: 'Generated GeoTIFF exceeds 50 MB size limit. Narrow the AOI or increase scale.',
      });
      return;
    }

    const filename = `${indexType}_${startDate}_to_${endDate}.tif`;
    res.status(200);
    res.setHeader('Content-Type', 'image/tiff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-GEE-Scale-Meters', String(artifact.effectiveScale));
    res.setHeader('X-GEE-Valid-Pixels', String(artifact.stats.valid_pixel_count ?? 0));
    res.setHeader(
      'X-GEE-Collection',
      indexType === 'LAND_USE' ? 'ESA/WorldCover/v200' : 'COPERNICUS/S2_SR_HARMONIZED'
    );
    res.send(tifBuf);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'GeoTIFF export failed';
    res.status(500).json({ success: false, error: msg });
  }
}

async function summarizeZone(
  zoneGeom: GeoJsonGeometry,
  startDate: string,
  endDate: string,
  maxCloud: number,
  precomputedItems?: StacFeature[]
) {
  const rawItems = precomputedItems ?? (await searchSentinel2Items(zoneGeom, startDate, endDate));
  const uniquePassing = deduplicateByDate(rawItems).filter((i) => getItemCloud(i) <= maxCloud);
  if (uniquePassing.length === 0) {
    return {
      observation_count: 0,
      NDVI: null,
      NDWI: null,
      NSMI: null,
      water_persistence_pct: null,
    };
  }

  const sampled = downsampleEvenly(uniquePassing, 10);
  const results = await mapWithConcurrency(sampled, 8, async (item) => {
    try {
      return await samplePolygonScene(item, zoneGeom);
    } catch {
      return null;
    }
  });

  const valid = results.filter((r): r is NonNullable<typeof r> => Boolean(r && r.valid));
  if (valid.length === 0) {
    return {
      observation_count: 0,
      NDVI: null,
      NDWI: null,
      NSMI: null,
      water_persistence_pct: null,
    };
  }

  const medianOf = (vals: Array<number | null>) => {
    const clean = vals.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
    if (clean.length === 0) return null;
    const mid = Math.floor(clean.length / 2);
    return roundNum(clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2, 4);
  };

  const waterPcts = valid
    .map((r) => r.waterPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const avgWaterPct =
    waterPcts.length > 0
      ? roundNum(waterPcts.reduce((s, v) => s + v, 0) / waterPcts.length, 2)
      : null;

  return {
    observation_count: uniquePassing.length,
    NDVI: medianOf(valid.map((v) => v.NDVI)),
    NDWI: medianOf(valid.map((v) => v.NDWI)),
    NSMI: medianOf(valid.map((v) => v.NSMI)),
    water_persistence_pct: avgWaterPct,
  };
}

async function fetchWorldCoverClasses(outerGeom: GeoJsonGeometry) {
  const wcKey = `wc:${JSON.stringify(geometryBbox(outerGeom).map((v) => Number(v.toFixed(4))))}`;
  try {
    return await coalesceInflight(wcKey, async () => {
      const stac = await fetchJson<{ features?: StacFeature[] }>(
        `${PC_STAC_URL}/search`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            collections: [WORLDCOVER_COLLECTION],
            intersects: outerGeom,
            limit: 1,
          }),
        },
        12000
      );
      const wcItem = stac.features?.[0];
      if (!wcItem) return { dataset: 'ESA/WorldCover/v200', classes: {} };

      const statsResp = await fetchJson<{ properties?: { statistics?: Record<string, StatEntry> } }>(
        `${PC_DATA_URL}/item/statistics?collection=${WORLDCOVER_COLLECTION}&item=${encodeURIComponent(
          wcItem.id
        )}&assets=map&categorical=true`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'Feature', properties: {}, geometry: outerGeom }),
        },
        15000
      );

      const mapStat = statsResp.properties?.statistics?.map_b1;
      const counts = mapStat?.histogram?.[0] || [];
      const codes = mapStat?.histogram?.[1] || [];
      const total = counts.reduce((s, c) => s + Number(c || 0), 0) || 1;

      const entries: Array<[string, number]> = [];
      for (let i = 0; i < codes.length; i++) {
        const code = Math.round(codes[i]);
        const cnt = Number(counts[i] || 0);
        if (cnt <= 0) continue;
        const label = WORLDCOVER_LABELS[code] || `Class ${code}`;
        const pct = roundNum((cnt / total) * 100, 2) ?? 0;
        entries.push([label, pct]);
      }
      entries.sort((a, b) => b[1] - a[1]);

      const classes: Record<string, number> = {};
      for (const [label, pct] of entries) {
        classes[label] = pct;
      }

      return {
        dataset: 'ESA/WorldCover/v200',
        classes,
      };
    });
  } catch {
    return { dataset: 'ESA/WorldCover/v200', classes: {} };
  }
}

function buildSurroundingAnnularRing(
  pondGeom: GeoJsonGeometry,
  bufferM: number
): { outerGeom: GeoJsonGeometry; surroundingRing: GeoJsonGeometry } {
  const pondFeature = {
    type: 'Feature' as const,
    properties: {},
    geometry: pondGeom as never,
  };
  const outerFeature = buffer(pondFeature, bufferM / 1000, {
    units: 'kilometers',
    steps: 16,
  });
  if (!outerFeature || !outerFeature.geometry) {
    throw new Error('Failed to buffer farm pond boundary.');
  }

  const diffFeature = difference({
    type: 'FeatureCollection',
    features: [outerFeature as never, pondFeature as never],
  });
  if (!diffFeature || !diffFeature.geometry) {
    throw new Error('Failed to construct surrounding agricultural ring outside the pond.');
  }

  return {
    outerGeom: outerFeature.geometry as unknown as GeoJsonGeometry,
    surroundingRing: diffFeature.geometry as unknown as GeoJsonGeometry,
  };
}

export async function handlePondAnalyze(req: express.Request, res: express.Response) {
  try {
    const data = req.body || {};
    const rawPondGeom = data.pond_geometry || data.geometry;
    const point = data.point as { lat?: number; lng?: number } | undefined;

    const pondRadiusNum = Number(data.pond_radius_m ?? 35);
    const bufferNum = Number(data.buffer_m ?? 200);
    if (!Number.isFinite(pondRadiusNum) || pondRadiusNum < 10 || pondRadiusNum > 500) {
      res.status(400).json({ success: false, error: 'pond_radius_m must be between 10 and 500 meters.' });
      return;
    }
    if (!Number.isFinite(bufferNum) || bufferNum < 25 || bufferNum > 2000) {
      res.status(400).json({ success: false, error: 'buffer_m must be between 25 and 2000 meters.' });
      return;
    }
    const pondRadiusM = pondRadiusNum;
    const bufferM = bufferNum;

    const startDate = String(data.start_date || '2020-01-01');
    const endDate = String(data.end_date || '2020-12-31');
    const dateCheck = validateDateRange(startDate, endDate);
    if (!dateCheck.valid) {
      res.status(400).json({ success: false, error: dateCheck.error || 'Invalid start_date / end_date range' });
      return;
    }

    const maxCloud = validateMaxCloud(data.max_cloud, 30);
    if (maxCloud === null) {
      res.status(400).json({ success: false, error: 'max_cloud must be between 0 and 100.' });
      return;
    }

    let pondGeom: GeoJsonGeometry;
    if (rawPondGeom) {
      const geomCheck = validateAndNormalizeGeometry(rawPondGeom);
      if (!geomCheck.geometry) {
        res.status(400).json({ success: false, error: geomCheck.error || 'Invalid pond_geometry GeoJSON.' });
        return;
      }
      if (geomCheck.geometry.type === 'Point') {
        const coords = geomCheck.geometry.coordinates as [number, number];
        pondGeom = circlePolygon(Number(coords[0]), Number(coords[1]), pondRadiusM);
      } else {
        pondGeom = geomCheck.geometry;
      }
    } else if (point && point.lat != null && point.lng != null) {
      const lat = Number(point.lat);
      const lng = Number(point.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        res.status(400).json({ success: false, error: 'Invalid pond GPS coordinates.' });
        return;
      }
      pondGeom = circlePolygon(lng, lat, pondRadiusM);
    } else {
      res.status(400).json({ success: false, error: 'Provide pond_geometry GeoJSON or pond GPS point' });
      return;
    }

    const { outerGeom, surroundingRing } = buildSurroundingAnnularRing(pondGeom, bufferM);
    const pondAreaM2 = roundNum(area({ type: 'Feature', properties: {}, geometry: pondGeom as never }), 1);
    const surroundingAreaM2 = roundNum(area({ type: 'Feature', properties: {}, geometry: surroundingRing as never }), 1);

    const beforeRange = data.before_range as { start_date?: string; end_date?: string } | undefined;
    const afterRange = data.after_range as { start_date?: string; end_date?: string } | undefined;

    if (
      (beforeRange?.start_date || beforeRange?.end_date) &&
      !validateDateRange(String(beforeRange?.start_date || ''), String(beforeRange?.end_date || '')).valid
    ) {
      res.status(400).json({ success: false, error: 'Invalid before_range start_date / end_date.' });
      return;
    }
    if (
      (afterRange?.start_date || afterRange?.end_date) &&
      !validateDateRange(String(afterRange?.start_date || ''), String(afterRange?.end_date || '')).valid
    ) {
      res.status(400).json({ success: false, error: 'Invalid after_range start_date / end_date.' });
      return;
    }

    const pondCacheKey = `pond_resp_v2:${JSON.stringify(pondGeom)}:${bufferM}:${startDate}:${endDate}:${maxCloud}:${beforeRange?.start_date || ''}:${afterRange?.start_date || ''}`;

    const payload = await coalesceInflight(pondCacheKey, async () => {
      const [sharedStacItems, landcover] = await Promise.all([
        searchSentinel2Items(outerGeom, startDate, endDate),
        fetchWorldCoverClasses(outerGeom),
      ]);

      const [pondSummary, surroundingSummary] = await Promise.all([
        summarizeZone(pondGeom, startDate, endDate, maxCloud, sharedStacItems),
        summarizeZone(surroundingRing, startDate, endDate, maxCloud, sharedStacItems),
      ]);

      let beforeAfter: Record<string, unknown> | null = null;
      if (
        beforeRange?.start_date &&
        beforeRange?.end_date &&
        afterRange?.start_date &&
        afterRange?.end_date
      ) {
        const [beforeZone, afterZone] = await Promise.all([
          summarizeZone(surroundingRing, beforeRange.start_date, beforeRange.end_date, maxCloud),
          summarizeZone(surroundingRing, afterRange.start_date, afterRange.end_date, maxCloud),
        ]);
        const ndviDelta =
          beforeZone.NDVI !== null && afterZone.NDVI !== null
            ? roundNum(afterZone.NDVI - beforeZone.NDVI, 4)
            : null;
        beforeAfter = {
          before: beforeZone,
          after: afterZone,
          observed_surrounding_ndvi_delta: ndviDelta,
          causation_note:
            'Observed satellite spectral difference only; establishing causal pond impact requires hydrologic controls, rainfall normalization, and field verification.',
        };
      }

      return {
        success: true,
        date_range: `${startDate} to ${endDate}`,
        max_cloud: maxCloud,
        pond_zone: { ...pondSummary, area_m2: pondAreaM2 },
        surrounding_agriculture_zone: { ...surroundingSummary, area_m2: surroundingAreaM2 },
        geometry_zones: {
          pond_area_m2: pondAreaM2,
          surrounding_ring_area_m2: surroundingAreaM2,
          buffer_m: bufferM,
          excludes_pond_core: true,
          pond_geometry: pondGeom,
          surrounding_ring_geometry: surroundingRing,
        },
        landcover_esa_worldcover: landcover,
        before_after_comparison: beforeAfter,
        data_source: 'COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 L2A)',
      };
    });

    res.json(payload);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Pond analysis failed';
    res.status(502).json({ success: false, error: msg });
  }
}
