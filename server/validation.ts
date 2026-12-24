import area from '@turf/area';

export interface GeoJsonGeometry {
  type: 'Point' | 'Polygon' | 'MultiPolygon';
  coordinates: unknown;
}

export const SENTINEL2_MIN_DATE = '2015-06-23';
export const MAX_DATE_SPAN_DAYS = 3655; // ~10 years
export const MAX_GEOJSON_BYTES = 256 * 1024;
export const MAX_GEOMETRY_VERTICES = 5000;
export const MAX_AOI_SPAN_METERS = 100_000; // 100 km
export const MAX_AOI_AREA_SQM = 250_000_000; // 250 km^2
export const MAX_GEOTIFF_BYTES = 50 * 1024 * 1024; // 50 MB

const VALID_INDEX_TYPES = new Set([
  'NDVI',
  'NDWI',
  'NSMI',
  'VEGETATION_CLASS',
  'LAND_USE',
  'TRUE_COLOR',
]);

export function validateIndexType(raw: unknown): string | null {
  const val = String(raw ?? 'NDVI').trim().toUpperCase();
  return VALID_INDEX_TYPES.has(val) ? val : null;
}

export function validateMaxCloud(raw: unknown, fallback = 30): number | null {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  return num;
}

export function validateScale(raw: unknown, nativeScale: number): number | null {
  if (raw === undefined || raw === null || raw === '') return nativeScale;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 10 || num > 1000) return null;
  return Math.round(num);
}

export function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function validateDateRange(startDate: string, endDate: string): {
  valid: boolean;
  error?: string;
} {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    return { valid: false, error: 'Dates must be valid calendar dates in YYYY-MM-DD format.' };
  }
  if (startDate < SENTINEL2_MIN_DATE) {
    return {
      valid: false,
      error: `start_date cannot precede Sentinel-2 mission launch (${SENTINEL2_MIN_DATE}).`,
    };
  }
  const todayPlus1 = new Date(Date.now() + 86400 * 1000).toISOString().slice(0, 10);
  if (endDate > todayPlus1 || startDate > todayPlus1) {
    return { valid: false, error: 'Dates cannot be in the future.' };
  }
  const sMs = new Date(`${startDate}T00:00:00Z`).getTime();
  const eMs = new Date(`${endDate}T00:00:00Z`).getTime();
  if (sMs > eMs) {
    return { valid: false, error: 'start_date must be on or before end_date.' };
  }
  const spanDays = (eMs - sMs) / 86400000;
  if (spanDays > MAX_DATE_SPAN_DAYS) {
    return {
      valid: false,
      error: `Date range cannot exceed ${MAX_DATE_SPAN_DAYS} days (~10 years) per request.`,
    };
  }
  return { valid: true };
}

function isValidLngLatPair(pt: unknown): pt is [number, number] {
  if (!Array.isArray(pt) || pt.length < 2) return false;
  const lng = Number(pt[0]);
  const lat = Number(pt[1]);
  return (
    typeof pt[0] === 'number' &&
    typeof pt[1] === 'number' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function validateRing(ring: unknown, vertexCounter: { count: number }): boolean {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  for (const pt of ring) {
    vertexCounter.count += 1;
    if (vertexCounter.count > MAX_GEOMETRY_VERTICES) return false;
    if (!isValidLngLatPair(pt)) return false;
  }
  const first = ring[0] as [number, number];
  const last = ring[ring.length - 1] as [number, number];
  return Math.abs(first[0] - last[0]) <= 1e-6 && Math.abs(first[1] - last[1]) <= 1e-6;
}

export function extractPoints(coords: unknown, out: Array<[number, number]>) {
  if (!Array.isArray(coords)) return;
  if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
    out.push([coords[0], coords[1]]);
    return;
  }
  for (const child of coords) {
    extractPoints(child, out);
  }
}

export function geometryBbox(geom: { type: string; coordinates: unknown }): [number, number, number, number] {
  const pts: Array<[number, number]> = [];
  extractPoints(geom.coordinates, pts);
  if (pts.length === 0) return [0, 0, 0, 0];
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of pts) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }
  if (geom.type === 'Point' || (maxLng - minLng < 0.0002 && maxLat - minLat < 0.0002)) {
    const pad = 0.004;
    return [minLng - pad, minLat - pad, maxLng + pad, maxLat + pad];
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function estimateBboxSpanMeters(geom: { type: string; coordinates: unknown }): {
  widthM: number;
  heightM: number;
} {
  const [minLng, minLat, maxLng, maxLat] = geometryBbox(geom);
  const midLat = (minLat + maxLat) / 2;
  const heightM = Math.max(20, (maxLat - minLat) * 111320);
  const widthM = Math.max(
    20,
    (maxLng - minLng) * 111320 * Math.max(0.1, Math.cos((midLat * Math.PI) / 180))
  );
  return { widthM, heightM };
}

export function validateAndNormalizeGeometry(
  raw: unknown,
  allowedTypes: Array<'Point' | 'Polygon' | 'MultiPolygon'> = ['Point', 'Polygon', 'MultiPolygon']
): { geometry: GeoJsonGeometry | null; error?: string } {
  if (!raw) return { geometry: null, error: 'Missing GeoJSON geometry.' };

  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_GEOJSON_BYTES) {
      return { geometry: null, error: 'GeoJSON payload exceeds 256 KB size limit.' };
    }
    try {
      obj = JSON.parse(raw);
    } catch {
      return { geometry: null, error: 'Malformed GeoJSON string.' };
    }
  } else {
    try {
      if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_GEOJSON_BYTES) {
        return { geometry: null, error: 'GeoJSON payload exceeds 256 KB size limit.' };
      }
    } catch {
      return { geometry: null, error: 'Invalid GeoJSON object.' };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { geometry: null, error: 'GeoJSON must be a JSON object.' };
  }

  const record = obj as Record<string, unknown>;
  if (record.type === 'FeatureCollection') {
    if (!Array.isArray(record.features) || record.features.length === 0) {
      return { geometry: null, error: 'GeoJSON FeatureCollection contains no features.' };
    }
    return validateAndNormalizeGeometry(record.features[0], allowedTypes);
  }
  if (record.type === 'Feature') {
    if (!record.geometry) {
      return { geometry: null, error: 'GeoJSON Feature has no geometry.' };
    }
    return validateAndNormalizeGeometry(record.geometry, allowedTypes);
  }

  const gType = record.type;
  if (gType !== 'Point' && gType !== 'Polygon' && gType !== 'MultiPolygon') {
    return { geometry: null, error: `Unsupported GeoJSON geometry type: ${String(gType)}` };
  }
  if (!allowedTypes.includes(gType)) {
    return { geometry: null, error: `Geometry type ${gType} is not allowed for this endpoint.` };
  }

  const coords = record.coordinates;
  const vertexCounter = { count: 0 };

  if (gType === 'Point') {
    if (!isValidLngLatPair(coords)) {
      return { geometry: null, error: 'Invalid Point coordinates (expected [lng, lat] within valid bounds).' };
    }
    return {
      geometry: { type: 'Point', coordinates: [Number(coords[0]), Number(coords[1])] },
    };
  }

  if (gType === 'Polygon') {
    if (!Array.isArray(coords) || coords.length === 0) {
      return { geometry: null, error: 'Polygon must contain at least one linear ring.' };
    }
    for (const ring of coords) {
      if (!validateRing(ring, vertexCounter)) {
        return {
          geometry: null,
          error: 'Polygon rings must be closed with >= 4 valid [lng, lat] vertices (max 5000 total).',
        };
      }
    }
  } else if (gType === 'MultiPolygon') {
    if (!Array.isArray(coords) || coords.length === 0) {
      return { geometry: null, error: 'MultiPolygon must contain at least one polygon.' };
    }
    for (const poly of coords) {
      if (!Array.isArray(poly) || poly.length === 0) {
        return { geometry: null, error: 'Invalid polygon inside MultiPolygon.' };
      }
      for (const ring of poly) {
        if (!validateRing(ring, vertexCounter)) {
          return {
            geometry: null,
            error: 'MultiPolygon rings must be closed with >= 4 valid [lng, lat] vertices (max 5000 total).',
          };
        }
      }
    }
  }

  const normalized: GeoJsonGeometry = { type: gType, coordinates: coords };
  const { widthM, heightM } = estimateBboxSpanMeters(normalized);
  if (widthM > MAX_AOI_SPAN_METERS || heightM > MAX_AOI_SPAN_METERS) {
    return {
      geometry: null,
      error: `AOI extent (${Math.round(Math.max(widthM, heightM) / 1000)} km) exceeds 100 km maximum limit.`,
    };
  }

  const sqMeters = area({ type: 'Feature', properties: {}, geometry: normalized as never });
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) {
    return { geometry: null, error: 'Polygon AOI has zero or invalid geodesic area.' };
  }
  if (sqMeters > MAX_AOI_AREA_SQM) {
    return {
      geometry: null,
      error: `AOI area (${(sqMeters / 1e6).toFixed(1)} km²) exceeds 250 km² maximum limit.`,
    };
  }

  return { geometry: normalized };
}
