/**
 * geometryUtils.js
 * Exact geodesic geometry metrics and GeoJSON parser for farm ponds & AOIs.
 * Never fabricates default/sample polygons.
 */

const EARTH_RADIUS_M = 6378137;
const DEG_TO_RAD = Math.PI / 180;

function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function ringAreaSqM(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  let total = 0;
  const len = ring.length;
  for (let i = 0; i < len; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % len];
    if (!Array.isArray(p1) || !Array.isArray(p2)) continue;
    const lng1 = Number(p1[0]) * DEG_TO_RAD;
    const lat1 = Number(p1[1]) * DEG_TO_RAD;
    const lng2 = Number(p2[0]) * DEG_TO_RAD;
    const lat2 = Number(p2[1]) * DEG_TO_RAD;
    total += (lng2 - lng1) * (2 + Math.sin(lat1) + Math.sin(lat2));
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

export function computeGeodesicAreaSqM(geometry) {
  if (!geometry) return null;
  if (geometry.type === "Polygon") {
    const rings = geometry.coordinates || [];
    if (!rings.length) return null;
    let area = ringAreaSqM(rings[0]);
    for (let i = 1; i < rings.length; i++) {
      area -= ringAreaSqM(rings[i]);
    }
    return Math.max(0, area);
  }
  if (geometry.type === "MultiPolygon") {
    const polys = geometry.coordinates || [];
    let area = 0;
    for (const poly of polys) {
      if (!poly?.length) continue;
      let polyArea = ringAreaSqM(poly[0]);
      for (let i = 1; i < poly.length; i++) {
        polyArea -= ringAreaSqM(poly[i]);
      }
      area += Math.max(0, polyArea);
    }
    return area;
  }
  return null;
}

export function computePerimeterM(geometry) {
  if (!geometry) return null;
  const sumRing = (ring) => {
    if (!Array.isArray(ring) || ring.length < 2) return 0;
    let dist = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      dist += haversineMeters(
        Number(ring[i][1]),
        Number(ring[i][0]),
        Number(ring[i + 1][1]),
        Number(ring[i + 1][0])
      );
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      dist += haversineMeters(Number(last[1]), Number(last[0]), Number(first[1]), Number(first[0]));
    }
    return dist;
  };

  if (geometry.type === "Polygon" && geometry.coordinates?.[0]) {
    return sumRing(geometry.coordinates[0]);
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.reduce(
      (acc, poly) => acc + (poly?.[0] ? sumRing(poly[0]) : 0),
      0
    );
  }
  return null;
}

export function computeCentroid(geometry) {
  if (!geometry) return null;
  if (geometry.type === "Point" && Array.isArray(geometry.coordinates)) {
    return {
      lat: Number(geometry.coordinates[1]),
      lng: Number(geometry.coordinates[0]),
    };
  }
  const ring =
    geometry.type === "Polygon"
      ? geometry.coordinates?.[0]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates?.[0]?.[0]
        : null;
  if (!Array.isArray(ring) || ring.length === 0) return null;
  const unique =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.slice(0, -1)
      : ring;
  if (!unique.length) return null;
  const sumLng = unique.reduce((s, c) => s + Number(c[0]), 0);
  const sumLat = unique.reduce((s, c) => s + Number(c[1]), 0);
  return {
    lat: Number((sumLat / unique.length).toFixed(6)),
    lng: Number((sumLng / unique.length).toFixed(6)),
  };
}

export function computeBounds(geometry) {
  if (!geometry) return null;
  const coords = [];
  if (geometry.type === "Point" && Array.isArray(geometry.coordinates)) {
    coords.push(geometry.coordinates);
  } else if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates?.[0])) {
    coords.push(...geometry.coordinates[0]);
  } else if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly?.[0])) coords.push(...poly[0]);
    }
  }
  if (!coords.length) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const c of coords) {
    const lng = Number(c[0]);
    const lat = Number(c[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  if (!Number.isFinite(minLat)) return null;
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
}

export function geometryToLeafletPositions(geometry) {
  if (!geometry) return null;
  if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.map((ring) =>
      ring.map(([lng, lat]) => [Number(lat), Number(lng)])
    );
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.map((poly) =>
      poly.map((ring) => ring.map(([lng, lat]) => [Number(lat), Number(lng)]))
    );
  }
  return null;
}

export function closePolygonRing(latLngPoints) {
  if (!Array.isArray(latLngPoints) || latLngPoints.length < 3) return null;
  const ring = latLngPoints.map((pt) => [
    Number(Number(pt.lng).toFixed(6)),
    Number(Number(pt.lat).toFixed(6)),
  ]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return {
    type: "Polygon",
    coordinates: [ring],
  };
}

export function buildPondRecord({
  id,
  name,
  geometry,
  point,
  source = "geojson",
  properties = {},
}) {
  const normalizedGeom =
    geometry ||
    (point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng))
      ? { type: "Point", coordinates: [Number(point.lng), Number(point.lat)] }
      : null);

  if (!normalizedGeom) return null;

  const centroid = computeCentroid(normalizedGeom) || point;
  const areaSqM = computeGeodesicAreaSqM(normalizedGeom);
  const perimeterM = computePerimeterM(normalizedGeom);
  const bounds = computeBounds(normalizedGeom);
  const isPolygon =
    normalizedGeom.type === "Polygon" || normalizedGeom.type === "MultiPolygon";

  return {
    id: id || `pond-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name:
      name ||
      (centroid
        ? `Pond ${centroid.lat.toFixed(4)}°N, ${centroid.lng.toFixed(4)}°E`
        : "Imported AOI"),
    source,
    mode: isPolygon ? "polygon" : "point",
    geometry: normalizedGeom,
    centroid,
    areaSqM,
    areaHa: areaSqM != null ? areaSqM / 10000 : null,
    perimeterM,
    bounds,
    properties,
    createdAt: new Date().toISOString(),
  };
}

export function parseGeoJsonToPonds(parsed, fileName = "Imported GeoJSON") {
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid JSON file.");
  }

  const baseName = fileName.replace(/\.(geo)?json$/i, "");
  const records = [];

  if (parsed.type === "FeatureCollection" && Array.isArray(parsed.features)) {
    parsed.features.forEach((feat, idx) => {
      if (!feat?.geometry) return;
      const props = feat.properties || {};
      const featName =
        props.name ||
        props.Name ||
        props.pond_name ||
        props.id ||
        `${baseName} #${idx + 1}`;
      const rec = buildPondRecord({
        name: String(featName),
        geometry: feat.geometry,
        source: `geojson:${fileName}`,
        properties: props,
      });
      if (rec) records.push(rec);
    });
    if (records.length > 0) return records;
  }

  if (parsed.type === "Feature" && parsed.geometry) {
    const props = parsed.properties || {};
    const featName = props.name || props.Name || props.pond_name || baseName;
    const rec = buildPondRecord({
      name: String(featName),
      geometry: parsed.geometry,
      source: `geojson:${fileName}`,
      properties: props,
    });
    if (rec) return [rec];
  }

  if (
    (parsed.type === "Polygon" ||
      parsed.type === "MultiPolygon" ||
      parsed.type === "Point") &&
    Array.isArray(parsed.coordinates)
  ) {
    const rec = buildPondRecord({
      name: baseName,
      geometry: parsed,
      source: `geojson:${fileName}`,
    });
    if (rec) return [rec];
  }

  // Fallback for coordinate-only JSON objects { lat, lng }
  const lat = Number(parsed.lat ?? parsed.latitude ?? parsed.y);
  const lng = Number(parsed.lng ?? parsed.lon ?? parsed.long ?? parsed.longitude ?? parsed.x);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    const rec = buildPondRecord({
      name: parsed.name || baseName,
      point: { lat, lng },
      geometry: parsed.geometry || null,
      source: `json:${fileName}`,
    });
    if (rec) return [rec];
  }

  throw new Error(
    "No valid GeoJSON Polygon, MultiPolygon, Point, or lat/lng coordinates found in file."
  );
}

export function formatArea(areaSqM) {
  if (areaSqM == null || !Number.isFinite(areaSqM)) {
    return { primary: "Point Sample (10m)", secondary: "No polygon boundary" };
  }
  const ha = areaSqM / 10000;
  if (ha >= 1) {
    return {
      primary: `${ha.toFixed(2)} ha`,
      secondary: `${Math.round(areaSqM).toLocaleString()} m²`,
    };
  }
  return {
    primary: `${Math.round(areaSqM).toLocaleString()} m²`,
    secondary: `${ha.toFixed(4)} ha`,
  };
}
