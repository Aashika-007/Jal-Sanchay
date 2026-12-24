import datetime
import json
import math
import ee

SENTINEL2_MIN_DATE = "2015-06-23"
MAX_DATE_SPAN_DAYS = 3655
MAX_GEOJSON_BYTES = 256 * 1024
MAX_GEOMETRY_VERTICES = 5000
MAX_AOI_SPAN_METERS = 100000.0
MAX_AOI_AREA_SQM = 250000000.0
MAX_GEOTIFF_BYTES = 50 * 1024 * 1024


def validate_date_range(start_date, end_date):
    try:
        if not isinstance(start_date, str) or not isinstance(end_date, str):
            return False
        s = datetime.datetime.strptime(start_date, "%Y-%m-%d").date()
        e = datetime.datetime.strptime(end_date, "%Y-%m-%d").date()
        min_date = datetime.datetime.strptime(SENTINEL2_MIN_DATE, "%Y-%m-%d").date()
        max_date = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)).date()
        if s < min_date or s > max_date or e > max_date:
            return False
        if s > e:
            return False
        if (e - s).days > MAX_DATE_SPAN_DAYS:
            return False
        return True
    except (ValueError, TypeError):
        return False


def exclusive_end_date(end_date):
    """
    Earth Engine .filterDate(start, end) treats `end` as exclusive.
    Advance by +1 day so the user's selected final date is included.
    """
    e = datetime.datetime.strptime(end_date, "%Y-%m-%d")
    return (e + datetime.timedelta(days=1)).strftime("%Y-%m-%d")


def _is_valid_lng_lat(pt):
    if not isinstance(pt, (list, tuple)) or len(pt) < 2:
        return False
    try:
        lng = float(pt[0])
        lat = float(pt[1])
    except (TypeError, ValueError):
        return False
    return (
        math.isfinite(lng)
        and math.isfinite(lat)
        and -180.0 <= lng <= 180.0
        and -90.0 <= lat <= 90.0
    )


def _validate_ring(ring, vertex_counter):
    if not isinstance(ring, list) or len(ring) < 4:
        raise ValueError("Polygon rings must be closed arrays with at least 4 [lng, lat] points.")
    for pt in ring:
        vertex_counter["count"] += 1
        if vertex_counter["count"] > MAX_GEOMETRY_VERTICES:
            raise ValueError(f"Geometry exceeds maximum {MAX_GEOMETRY_VERTICES} vertices.")
        if not _is_valid_lng_lat(pt):
            raise ValueError("Geometry contains invalid or out-of-bounds [lng, lat] coordinates.")
    first, last = ring[0], ring[-1]
    if abs(float(first[0]) - float(last[0])) > 1e-6 or abs(float(first[1]) - float(last[1])) > 1e-6:
        raise ValueError("Polygon ring must be closed (first coordinate must equal last coordinate).")


def _approx_ring_area_sqm(ring):
    if len(ring) < 3:
        return 0.0
    earth_r = 6378137.0
    deg_to_rad = math.pi / 180.0
    total = 0.0
    n = len(ring)
    for i in range(n):
        p1 = ring[i]
        p2 = ring[(i + 1) % n]
        lng1 = float(p1[0]) * deg_to_rad
        lat1 = float(p1[1]) * deg_to_rad
        lng2 = float(p2[0]) * deg_to_rad
        lat2 = float(p2[1]) * deg_to_rad
        total += (lng2 - lng1) * (2.0 + math.sin(lat1) + math.sin(lat2))
    return abs((total * earth_r * earth_r) / 2.0)


def _approx_polygon_area_sqm(norm_geom):
    g_type = norm_geom.get("type")
    coords = norm_geom.get("coordinates") or []
    if g_type == "Polygon" and coords:
        area_sqm = _approx_ring_area_sqm(coords[0])
        for hole in coords[1:]:
            area_sqm -= _approx_ring_area_sqm(hole)
        return max(0.0, area_sqm)
    if g_type == "MultiPolygon":
        total = 0.0
        for poly in coords:
            if not poly:
                continue
            poly_area = _approx_ring_area_sqm(poly[0])
            for hole in poly[1:]:
                poly_area -= _approx_ring_area_sqm(hole)
            total += max(0.0, poly_area)
        return total
    return 0.0


def normalize_geojson_geometry(raw_geometry, allowed_types=("Point", "Polygon", "MultiPolygon")):
    """
    Normalizes FeatureCollection / Feature / Geometry dicts to a validated raw GeoJSON geometry object,
    enforcing coordinate bounds, vertex limits, ring closure, and AOI extent/area caps.
    """
    if isinstance(raw_geometry, str):
        if len(raw_geometry.encode("utf-8")) > MAX_GEOJSON_BYTES:
            raise ValueError("GeoJSON payload exceeds 256 KB limit.")
        raw_geometry = json.loads(raw_geometry)
    if not isinstance(raw_geometry, dict):
        raise ValueError("Invalid GeoJSON geometry payload.")

    if len(json.dumps(raw_geometry).encode("utf-8")) > MAX_GEOJSON_BYTES:
        raise ValueError("GeoJSON payload exceeds 256 KB limit.")

    g_type = raw_geometry.get("type")
    if g_type == "FeatureCollection":
        features = raw_geometry.get("features") or []
        if not features:
            raise ValueError("FeatureCollection contains no features.")
        return normalize_geojson_geometry(features[0], allowed_types=allowed_types)
    if g_type == "Feature":
        geom = raw_geometry.get("geometry")
        if not geom:
            raise ValueError("GeoJSON Feature has no geometry.")
        return normalize_geojson_geometry(geom, allowed_types=allowed_types)

    if g_type not in allowed_types:
        raise ValueError(f"Unsupported or disallowed GeoJSON geometry type: {g_type}")

    coords = raw_geometry.get("coordinates")
    vertex_counter = {"count": 0}

    if g_type == "Point":
        if not _is_valid_lng_lat(coords):
            raise ValueError("Invalid Point coordinates (expected [lng, lat] within bounds).")
        return {"type": "Point", "coordinates": [float(coords[0]), float(coords[1])]}

    if g_type == "Polygon":
        if not isinstance(coords, list) or not coords:
            raise ValueError("Polygon must contain at least one linear ring.")
        for ring in coords:
            _validate_ring(ring, vertex_counter)
    elif g_type == "MultiPolygon":
        if not isinstance(coords, list) or not coords:
            raise ValueError("MultiPolygon must contain at least one polygon.")
        for poly in coords:
            if not isinstance(poly, list) or not poly:
                raise ValueError("Invalid polygon inside MultiPolygon.")
            for ring in poly:
                _validate_ring(ring, vertex_counter)

    normalized = {"type": g_type, "coordinates": coords}
    width_m, height_m = estimate_bbox_span_meters(normalized)
    if width_m > MAX_AOI_SPAN_METERS or height_m > MAX_AOI_SPAN_METERS:
        raise ValueError("AOI extent exceeds 100 km maximum limit.")

    area_sqm = _approx_polygon_area_sqm(normalized)
    if area_sqm <= 0:
        raise ValueError("Polygon AOI has zero or invalid geodesic area.")
    if area_sqm > MAX_AOI_AREA_SQM:
        raise ValueError("AOI area exceeds 250 km² maximum limit.")

    return normalized


def geojson_to_ee_geometry(raw_geometry, point_buffer_m=10):
    """
    Converts GeoJSON to ee.Geometry while preserving exact polygon boundaries.
    Only buffers Point geometries by `point_buffer_m` (default 10m = 1 Sentinel-2 pixel).
    """
    norm = normalize_geojson_geometry(raw_geometry)
    geom = ee.Geometry(norm)
    if norm.get("type") == "Point" and point_buffer_m and point_buffer_m > 0:
        return geom.buffer(float(point_buffer_m))
    return geom


def estimate_bbox_span_meters(norm_geom):
    """
    Estimates bounding-box width/height in meters so GeoTIFF getDownloadURL
    and composite endpoints enforce consistent safe scale within byte limits.
    """
    g_type = norm_geom.get("type")
    coords = norm_geom.get("coordinates") or []
    pts = []
    if g_type == "Polygon" and coords:
        for ring in coords:
            pts.extend(ring)
    elif g_type == "MultiPolygon" and coords:
        for poly in coords:
            for ring in poly:
                pts.extend(ring)
    elif g_type == "Point" and len(coords) >= 2:
        pts = [coords]
    if not pts:
        return 1000.0, 1000.0

    lngs = [float(p[0]) for p in pts if len(p) >= 2]
    lats = [float(p[1]) for p in pts if len(p) >= 2]
    if not lngs or not lats:
        return 1000.0, 1000.0

    mid_lat = (min(lats) + max(lats)) / 2.0
    lat_m = max(20.0, (max(lats) - min(lats)) * 111320.0)
    lng_m = max(20.0, (max(lngs) - min(lngs)) * 111320.0 * max(0.1, math.cos(math.radians(mid_lat))))
    return lng_m, lat_m


def compute_raw_statistics(values, total_observation_count=None, valid_pixel_count=None):
    """
    Computes scientific statistics strictly from non-null raw observations,
    preserving the complete physically valid range [-1, +1].
    """
    clean = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    obs_count = len(clean)
    total_count = total_observation_count if total_observation_count is not None else obs_count
    missing_count = max(0, total_count - obs_count)
    px_count = valid_pixel_count if valid_pixel_count is not None else obs_count

    if obs_count == 0:
        return {
            "mean": None,
            "median": None,
            "min": None,
            "max": None,
            "valid_pixel_count": int(px_count),
            "observation_count": 0,
            "missing_observation_count": int(missing_count),
            "total_observation_count": int(total_count),
        }

    sorted_vals = sorted(clean)
    mid = obs_count // 2
    median = (
        sorted_vals[mid]
        if obs_count % 2 == 1
        else (sorted_vals[mid - 1] + sorted_vals[mid]) / 2.0
    )

    return {
        "mean": round(sum(clean) / obs_count, 4),
        "median": round(median, 4),
        "min": round(sorted_vals[0], 4),
        "max": round(sorted_vals[-1], 4),
        "valid_pixel_count": int(px_count),
        "observation_count": int(obs_count),
        "missing_observation_count": int(missing_count),
        "total_observation_count": int(total_count),
    }
