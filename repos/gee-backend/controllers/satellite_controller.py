import datetime
import json
import math
import traceback
from urllib.parse import urlencode

import ee
import requests
from flask import Response, jsonify, request

from config.gee import get_gee_status, init_earth_engine
from models.satellite_model import (
    INDEX_METADATA,
    S2_COLLECTION_ID,
    add_spectral_indices,
    get_s2_collection,
    get_s2_raw_collection,
    get_worldcover_histogram,
    mask_s2_clouds_scl,
)
from services.rag_service import analyze_with_rag, chat_with_rag
from utils.helpers import (
    MAX_GEOTIFF_BYTES,
    compute_raw_statistics,
    estimate_bbox_span_meters,
    geojson_to_ee_geometry,
    normalize_geojson_geometry,
    validate_date_range,
)
from utils.logger import logger


def _parse_bounded_float(raw_val, default, min_val, max_val, field_name):
    val = default if raw_val is None or raw_val == "" else raw_val
    try:
        num = float(val)
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} must be a finite number.")
    if not math.isfinite(num) or num < min_val or num > max_val:
        raise ValueError(f"{field_name} must be between {min_val} and {max_val}.")
    return num


def _parse_bounded_int(raw_val, default, min_val, max_val, field_name):
    val = default if raw_val is None or raw_val == "" else raw_val
    try:
        num = int(float(val))
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} must be an integer.")
    if num < min_val or num > max_val:
        raise ValueError(f"{field_name} must be between {min_val} and {max_val}.")
    return num


def _ensure_gee():
    if init_earth_engine():
        return None
    status = get_gee_status()
    return (
        jsonify({
            "success": False,
            "earth_engine": "unavailable",
            "error": status.get("error") or "Google Earth Engine is not initialized.",
        }),
        503,
    )


# -------------------- HEALTH -------------------- #

def health_check():
    status = get_gee_status()
    return jsonify({
        "status": "ok",
        "earth_engine": "connected" if status.get("initialized") else "unavailable",
    })


def api_health():
    err = _ensure_gee()
    if err:
        return err
    try:
        size = (
            ee.ImageCollection(S2_COLLECTION_ID)
            .limit(1)
            .size()
            .getInfo()
        )
        return jsonify({
            "status": "ok",
            "earth_engine": "connected",
            "collection": S2_COLLECTION_ID,
            "test_collection_size": size,
            "project": get_gee_status().get("project"),
            "timestamp": datetime.datetime.utcnow().isoformat() + "Z",
        })
    except Exception as e:
        logger.error("GEE health probe failed: %s", e, exc_info=True)
        return jsonify({
            "status": "error",
            "earth_engine": "unavailable",
            "message": str(e),
        }), 503


# -------------------- COMPOSITE -------------------- #

def _build_composite_stats(image, band_name, geom, scale, valid_scene_count, total_scene_count):
    reducer = (
        ee.Reducer.mean()
        .combine(ee.Reducer.median(), "", True)
        .combine(ee.Reducer.minMax(), "", True)
        .combine(ee.Reducer.count(), "", True)
    )
    raw = image.select(band_name).reduceRegion(
        reducer=reducer,
        geometry=geom,
        scale=scale,
        maxPixels=1e9,
        bestEffort=True,
        tileScale=2,
    ).getInfo() or {}

    mean_v = raw.get(f"{band_name}_mean")
    med_v = raw.get(f"{band_name}_median")
    min_v = raw.get(f"{band_name}_min")
    max_v = raw.get(f"{band_name}_max")
    px_count = int(raw.get(f"{band_name}_count") or 0)

    def _rnd(v):
        if v is None:
            return None
        fv = float(v)
        return round(fv, 4) if math.isfinite(fv) else None

    return {
        "mean": _rnd(mean_v),
        "median": _rnd(med_v),
        "min": _rnd(min_v),
        "max": _rnd(max_v),
        "valid_pixel_count": px_count,
        "observation_count": int(valid_scene_count),
        "missing_observation_count": max(0, int(total_scene_count) - int(valid_scene_count)),
        "total_observation_count": int(total_scene_count),
    }


def composite():
    if request.method == "OPTIONS":
        return jsonify({}), 200

    err = _ensure_gee()
    if err:
        return err

    try:
        data = request.get_json(silent=True) or {}
        raw_geometry = data.get("geometry")
        start_date = data.get("start_date", "2020-01-01")
        end_date = data.get("end_date", datetime.datetime.utcnow().strftime("%Y-%m-%d"))
        max_cloud = _parse_bounded_float(data.get("max_cloud"), 30.0, 0.0, 100.0, "max_cloud")
        index_type = str(data.get("index_type", "NDVI")).upper()

        if not raw_geometry:
            return jsonify({"success": False, "error": "Missing GeoJSON geometry"}), 400
        if not validate_date_range(start_date, end_date):
            return jsonify({"success": False, "error": "Invalid start_date / end_date range"}), 400
        if index_type not in INDEX_METADATA:
            return jsonify({"success": False, "error": f"Unsupported index_type: {index_type}"}), 400

        norm_geom = normalize_geojson_geometry(raw_geometry)
        geom = geojson_to_ee_geometry(norm_geom, point_buffer_m=10)
        meta = INDEX_METADATA[index_type]
        native_scale = meta["native_resolution_m"]
        requested_scale = _parse_bounded_int(data.get("scale"), native_scale, 10, 1000, "scale")

        span_x_m, span_y_m = estimate_bbox_span_meters(norm_geom)
        min_safe_scale = max(native_scale, math.ceil(max(span_x_m, span_y_m) / 1200.0))
        effective_scale = max(
            requested_scale,
            min_safe_scale,
            native_scale if index_type == "NSMI" else requested_scale,
        )

        total_scenes_col = get_s2_raw_collection(geom, start_date, end_date)
        total_scene_count = int(total_scenes_col.size().getInfo() or 0)

        collection = get_s2_collection(geom, start_date, end_date, max_cloud).sort("system:time_start")
        passing_count = int(collection.size().getInfo() or 0)

        download_qs = urlencode({
            "index": index_type,
            "start_date": start_date,
            "end_date": end_date,
            "max_cloud": max_cloud,
            "scale": effective_scale,
            "geometry": json.dumps(norm_geom),
        })
        download_url = f"/api/download/geotiff?{download_qs}"

        pipeline_meta = {
            "collection": S2_COLLECTION_ID,
            "cloud_masking": ["CLOUDY_PIXEL_PERCENTAGE", "SCL (retain 4, 5, 6)", "QA60 clear"],
            "formula": meta["formula"],
            "native_resolution_m": native_scale,
            "effective_scale_m": effective_scale,
            "reducer": "median",
            "exclusive_end_date_handled": True,
        }

        if passing_count == 0:
            return jsonify({
                "success": True,
                "index_type": index_type,
                "empty_period": True,
                "image_count": 0,
                "total_scene_count": total_scene_count,
                "tile_url": None,
                "vis_params": None,
                "date_range": f"{start_date} to {end_date}",
                "max_cloud": max_cloud,
                "scale": effective_scale,
                "native_resolution_m": native_scale,
                "download_url": None,
                "stats": {
                    "mean": None,
                    "median": None,
                    "min": None,
                    "max": None,
                    "valid_pixel_count": 0,
                    "observation_count": 0,
                    "missing_observation_count": total_scene_count,
                    "total_observation_count": total_scene_count,
                },
                "pipeline": pipeline_meta,
            })

        base_image = collection.median().clip(geom)

        if index_type == "NDVI":
            index_image = base_image.select("NDVI")
            vis_params = {
                "min": -0.2,
                "max": 0.9,
                "palette": ["#9e2a2b", "#e07a5f", "#f2cc8f", "#a6d96a", "#2d9b6f", "#0f5132"],
            }
            stats = _build_composite_stats(base_image, "NDVI", geom, effective_scale, passing_count, total_scene_count)
        elif index_type == "NDWI":
            index_image = base_image.select("NDWI")
            vis_params = {
                "min": -0.5,
                "max": 0.6,
                "palette": ["#8c510a", "#dfc27d", "#c7eae5", "#35978f", "#0369a1"],
            }
            stats = _build_composite_stats(base_image, "NDWI", geom, effective_scale, passing_count, total_scene_count)
        elif index_type == "NSMI":
            index_image = base_image.select("NSMI")
            vis_params = {
                "min": -0.2,
                "max": 0.85,
                "palette": ["#b45309", "#fcd34d", "#2dd4bf", "#0284c7"],
            }
            stats = _build_composite_stats(base_image, "NSMI", geom, effective_scale, passing_count, total_scene_count)
        else:  # TRUE_COLOR
            index_image = base_image.select(["B4", "B3", "B2"])
            vis_params = {"min": 0, "max": 3000}
            stats = _build_composite_stats(base_image, "B4", geom, effective_scale, passing_count, total_scene_count)

        # If all pixels inside the AOI were SCL/QA60-masked across every passing scene, return explicit empty state
        if stats["valid_pixel_count"] == 0:
            return jsonify({
                "success": True,
                "index_type": index_type,
                "empty_period": True,
                "image_count": passing_count,
                "total_scene_count": total_scene_count,
                "tile_url": None,
                "vis_params": vis_params,
                "date_range": f"{start_date} to {end_date}",
                "max_cloud": max_cloud,
                "scale": effective_scale,
                "native_resolution_m": native_scale,
                "download_url": None,
                "stats": stats,
                "pipeline": pipeline_meta,
            })

        map_id = ee.Image(index_image).getMapId(vis_params)

        return jsonify({
            "success": True,
            "index_type": index_type,
            "empty_period": False,
            "image_count": passing_count,
            "total_scene_count": total_scene_count,
            "tile_url": map_id["tile_fetcher"].url_format,
            "vis_params": vis_params,
            "date_range": f"{start_date} to {end_date}",
            "max_cloud": max_cloud,
            "scale": effective_scale,
            "native_resolution_m": native_scale,
            "download_url": download_url,
            "stats": stats,
            "pipeline": pipeline_meta,
        })

    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error("Composite failed: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# -------------------- TIME SERIES -------------------- #

def timeseries():
    if request.method == "OPTIONS":
        return jsonify({}), 200

    err = _ensure_gee()
    if err:
        return err

    try:
        data = request.get_json(silent=True) or {}
        point = data.get("point")
        raw_geometry = data.get("geometry")
        start_date = data.get("start_date", "2020-01-01")
        end_date = data.get("end_date", datetime.datetime.utcnow().strftime("%Y-%m-%d"))
        max_cloud = _parse_bounded_float(data.get("max_cloud"), 30.0, 0.0, 100.0, "max_cloud")
        index_type = str(data.get("index_type", "NDVI")).upper()

        if not validate_date_range(start_date, end_date):
            return jsonify({"success": False, "error": "Invalid start_date / end_date range"}), 400
        if index_type not in INDEX_METADATA:
            return jsonify({"success": False, "error": f"Unsupported index_type: {index_type}"}), 400

        analysis_mode = "point"
        if raw_geometry:
            norm_geom = normalize_geojson_geometry(raw_geometry)
            geom = geojson_to_ee_geometry(norm_geom, point_buffer_m=10)
            analysis_mode = "polygon" if norm_geom.get("type") in ("Polygon", "MultiPolygon") else "point"
        elif isinstance(point, dict) and point.get("lat") is not None and point.get("lng") is not None:
            lat = _parse_bounded_float(point["lat"], 0.0, -90.0, 90.0, "point.lat")
            lng = _parse_bounded_float(point["lng"], 0.0, -180.0, 180.0, "point.lng")
            buffer_m = _parse_bounded_float(data.get("buffer_m"), 10.0, 10.0, 2000.0, "buffer_m")
            geom = ee.Geometry.Point([lng, lat]).buffer(buffer_m)
            norm_geom = {"type": "Point", "coordinates": [lng, lat]}
        else:
            return jsonify({"success": False, "error": "Missing point coordinates or GeoJSON geometry"}), 400

        # Retrieve ALL actual Sentinel-2 acquisition scenes in AOI/date window so cloud-excluded dates are preserved as null
        raw_col = get_s2_raw_collection(geom, start_date, end_date).sort("system:time_start")

        def extract_scene_stats(img):
            cloud_pct = ee.Number(
                ee.Algorithms.If(
                    img.propertyNames().contains("CLOUDY_PIXEL_PERCENTAGE"),
                    img.get("CLOUDY_PIXEL_PERCENTAGE"),
                    0,
                )
            )
            passes_cloud = cloud_pct.lte(max_cloud)

            masked_img = add_spectral_indices(mask_s2_clouds_scl(img))

            # 10m native extraction for NDVI (B8, B4) & NDWI (B3, B8)
            stats_10m = masked_img.select(["NDVI", "NDWI"]).reduceRegion(
                reducer=ee.Reducer.mean().combine(ee.Reducer.count(), "", True),
                geometry=geom,
                scale=10,
                maxPixels=1e9,
                bestEffort=True,
                tileScale=2,
            )

            # 20m native extraction for NSMI (B11, B12)
            stats_20m = masked_img.select(["NSMI"]).reduceRegion(
                reducer=ee.Reducer.mean().combine(ee.Reducer.count(), "", True),
                geometry=geom,
                scale=20,
                maxPixels=1e9,
                bestEffort=True,
                tileScale=2,
            )

            ndvi_val = ee.Algorithms.If(passes_cloud, stats_10m.get("NDVI_mean"), None)
            ndwi_val = ee.Algorithms.If(passes_cloud, stats_10m.get("NDWI_mean"), None)
            nsmi_val = ee.Algorithms.If(passes_cloud, stats_20m.get("NSMI_mean"), None)
            px_10m = ee.Algorithms.If(passes_cloud, stats_10m.get("NDVI_count"), 0)
            px_20m = ee.Algorithms.If(passes_cloud, stats_20m.get("NSMI_count"), 0)

            return ee.Feature(None, {
                "date": img.date().format("YYYY-MM-dd"),
                "timestamp": img.get("system:time_start"),
                "scene_id": img.get("system:index"),
                "cloud_pct": cloud_pct,
                "passes_cloud_filter": passes_cloud,
                "NDVI": ndvi_val,
                "NDWI": ndwi_val,
                "NSMI": nsmi_val,
                "valid_pixel_count_10m": px_10m,
                "valid_pixel_count_20m": px_20m,
            })

        fc = ee.FeatureCollection(raw_col.map(extract_scene_stats)).getInfo()
        features = fc.get("features", [])

        # Merge multiple tiles from the exact same acquisition date if any exist across tile boundaries
        by_date = {}
        for f in features:
            props = f.get("properties") or {}
            date_str = props.get("date")
            if not date_str:
                continue

            passes_cloud = bool(props.get("passes_cloud_filter"))
            cloud_pct = props.get("cloud_pct")
            ndvi = props.get("NDVI")
            ndwi = props.get("NDWI")
            nsmi = props.get("NSMI")
            px10 = int(props.get("valid_pixel_count_10m") or 0)
            px20 = int(props.get("valid_pixel_count_20m") or 0)

            def _clean_idx(v):
                if v is None:
                    return None
                fv = float(v)
                if not math.isfinite(fv) or fv < -1.0 or fv > 1.0:
                    return None
                return round(fv, 4)

            ndvi_c = _clean_idx(ndvi) if passes_cloud else None
            ndwi_c = _clean_idx(ndwi) if passes_cloud else None
            nsmi_c = _clean_idx(nsmi) if passes_cloud else None

            is_valid = passes_cloud and (ndvi_c is not None or ndwi_c is not None or nsmi_c is not None)
            if not passes_cloud:
                mask_reason = f"Excluded: CLOUDY_PIXEL_PERCENTAGE ({cloud_pct}%) > {max_cloud}%"
            elif not is_valid:
                mask_reason = "Masked: 0 valid clear SCL (4,5,6) pixels in AOI"
            else:
                mask_reason = None

            entry = {
                "date": date_str,
                "scene_id": props.get("scene_id"),
                "NDVI": ndvi_c,
                "NDWI": ndwi_c,
                "NSMI": nsmi_c,
                "valid": is_valid,
                "masked": not is_valid,
                "cloud_pct": round(float(cloud_pct), 2) if cloud_pct is not None else None,
                "valid_pixel_count": px10 if index_type != "NSMI" else px20,
                "valid_pixel_count_10m": px10,
                "valid_pixel_count_20m": px20,
                "mask_reason": mask_reason,
            }

            if date_str not in by_date:
                by_date[date_str] = entry
            else:
                # If two Sentinel-2 granules exist on the same date, prefer a valid observation with higher valid_pixel_count
                existing = by_date[date_str]
                if entry["valid"] and (not existing["valid"] or entry["valid_pixel_count"] > existing["valid_pixel_count"]):
                    by_date[date_str] = entry

        series = sorted(by_date.values(), key=lambda r: r["date"])

        ndvi_vals = [r["NDVI"] for r in series if r["NDVI"] is not None]
        ndwi_vals = [r["NDWI"] for r in series if r["NDWI"] is not None]
        nsmi_vals = [r["NSMI"] for r in series if r["NSMI"] is not None]

        total_obs = len(series)
        sum_px_10m = sum(r["valid_pixel_count_10m"] for r in series if r["valid"])
        sum_px_20m = sum(r["valid_pixel_count_20m"] for r in series if r["valid"])

        ndvi_stats = compute_raw_statistics(ndvi_vals, total_obs, sum_px_10m)
        ndwi_stats = compute_raw_statistics(ndwi_vals, total_obs, sum_px_10m)
        nsmi_stats = compute_raw_statistics(nsmi_vals, total_obs, sum_px_20m)

        primary_stats = (
            ndwi_stats if index_type == "NDWI"
            else nsmi_stats if index_type == "NSMI"
            else ndvi_stats
        )

        return jsonify({
            "success": True,
            "mode": analysis_mode,
            "data": series,
            "count": total_obs,
            "valid_count": primary_stats["observation_count"],
            "masked_count": primary_stats["missing_observation_count"],
            "empty_period": primary_stats["observation_count"] == 0,
            "point": point if point else None,
            "geometry": norm_geom,
            "max_cloud": max_cloud,
            "stats": primary_stats,
            "ndvi_stats": ndvi_stats,
            "ndwi_stats": ndwi_stats,
            "nsmi_stats": nsmi_stats,
            "pipeline": {
                "collection": S2_COLLECTION_ID,
                "cloud_masking": ["CLOUDY_PIXEL_PERCENTAGE", "SCL (retain 4, 5, 6)", "QA60 clear"],
                "resolutions_m": {"NDVI": 10, "NDWI": 10, "NSMI": 20},
                "raw_values_preserved": True,
                "smoothing": "none (raw GEE acquisition observations preserved)",
                "exclusive_end_date_handled": True,
            },
        })

    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error("Timeseries failed: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# -------------------- GEOTIFF DOWNLOAD -------------------- #

def download_geotiff():
    if request.method == "OPTIONS":
        return jsonify({}), 200

    err = _ensure_gee()
    if err:
        return err

    try:
        body = request.get_json(silent=True) or {}
        index_type = str(request.args.get("index") or body.get("index_type") or "NDVI").upper()
        start_date = request.args.get("start_date") or body.get("start_date") or "2020-01-01"
        end_date = request.args.get("end_date") or body.get("end_date") or "2020-12-31"
        max_cloud = _parse_bounded_float(
            request.args.get("max_cloud") if request.args.get("max_cloud") is not None else body.get("max_cloud"),
            30.0,
            0.0,
            100.0,
            "max_cloud",
        )

        if not validate_date_range(start_date, end_date):
            return jsonify({"success": False, "error": "Invalid date range"}), 400
        if index_type not in INDEX_METADATA:
            return jsonify({"success": False, "error": f"Unsupported index_type: {index_type}"}), 400

        raw_geom_param = request.args.get("geometry") or body.get("geometry")
        if raw_geom_param:
            norm_geom = normalize_geojson_geometry(raw_geom_param)
        else:
            min_lng = request.args.get("min_lng")
            min_lat = request.args.get("min_lat")
            max_lng = request.args.get("max_lng")
            max_lat = request.args.get("max_lat")
            if None in (min_lng, min_lat, max_lng, max_lat):
                return jsonify({"success": False, "error": "Missing AOI geometry or bounding box"}), 400
            min_lng_f = _parse_bounded_float(min_lng, 0.0, -180.0, 180.0, "min_lng")
            max_lng_f = _parse_bounded_float(max_lng, 0.0, -180.0, 180.0, "max_lng")
            min_lat_f = _parse_bounded_float(min_lat, 0.0, -90.0, 90.0, "min_lat")
            max_lat_f = _parse_bounded_float(max_lat, 0.0, -90.0, 90.0, "max_lat")
            if min_lng_f >= max_lng_f or min_lat_f >= max_lat_f:
                return jsonify({"success": False, "error": "Invalid bounding box coordinates"}), 400
            norm_geom = normalize_geojson_geometry({
                "type": "Polygon",
                "coordinates": [[
                    [min_lng_f, min_lat_f],
                    [min_lng_f, max_lat_f],
                    [max_lng_f, max_lat_f],
                    [max_lng_f, min_lat_f],
                    [min_lng_f, min_lat_f],
                ]],
            })

        geom = geojson_to_ee_geometry(norm_geom, point_buffer_m=10)
        native_scale = INDEX_METADATA[index_type]["native_resolution_m"]
        requested_scale = _parse_bounded_int(
            request.args.get("scale") if request.args.get("scale") is not None else body.get("scale"),
            native_scale,
            10,
            1000,
            "scale",
        )

        # Enforce identical effective scale & resolution capping as /api/composite
        span_x_m, span_y_m = estimate_bbox_span_meters(norm_geom)
        max_dim_px = 1200.0
        min_safe_scale = max(native_scale, math.ceil(max(span_x_m, span_y_m) / max_dim_px))
        export_scale = max(
            requested_scale,
            min_safe_scale,
            native_scale if index_type == "NSMI" else requested_scale,
        )

        collection = get_s2_collection(geom, start_date, end_date, max_cloud).sort("system:time_start")
        count = int(collection.size().getInfo() or 0)
        if count == 0:
            return jsonify({
                "success": False,
                "error": f"No unmasked Sentinel-2 scenes found between {start_date} and {end_date} at <= {max_cloud}% cloud cover.",
            }), 404

        base_image = collection.median().clip(geom)
        px_band = "B4" if index_type == "TRUE_COLOR" else index_type
        px_check = base_image.select(px_band).reduceRegion(
            reducer=ee.Reducer.count(),
            geometry=geom,
            scale=export_scale,
            maxPixels=1e9,
            bestEffort=True,
            tileScale=2,
        ).getInfo() or {}
        if int(px_check.get(px_band) or 0) == 0:
            return jsonify({
                "success": False,
                "error": f"All pixels inside AOI were masked by SCL/QA60 cloud screening between {start_date} and {end_date}.",
            }), 404

        if index_type == "TRUE_COLOR":
            export_img = base_image.select(["B4", "B3", "B2"]).toFloat()
        else:
            export_img = base_image.select(index_type).toFloat()

        ee_download_url = export_img.getDownloadURL({
            "name": f"{index_type}_{start_date}_to_{end_date}",
            "region": geom,
            "scale": export_scale,
            "crs": "EPSG:4326",
            "format": "GEO_TIFF",
        })

        upstream = requests.get(ee_download_url, timeout=90)
        if upstream.status_code != 200:
            return jsonify({
                "success": False,
                "error": f"Earth Engine GeoTIFF download failed ({upstream.status_code}): {upstream.text[:300]}",
            }), 502

        if len(upstream.content) > MAX_GEOTIFF_BYTES:
            return jsonify({
                "success": False,
                "error": f"GeoTIFF export exceeds {MAX_GEOTIFF_BYTES // (1024 * 1024)} MB safety limit. Increase scale or reduce AOI extent.",
            }), 413

        filename = f"{index_type}_{start_date}_to_{end_date}.tif"
        return Response(
            upstream.content,
            status=200,
            mimetype="image/tiff",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "X-GEE-Scale-Meters": str(export_scale),
                "X-GEE-Collection": S2_COLLECTION_ID,
            },
        )

    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error("GeoTIFF export failed: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# -------------------- FARM POND & LAND COVER ANALYSIS -------------------- #

def pond_analyze():
    """
    Farm-pond-specific zonal analysis using real Sentinel-2 observations + ESA WorldCover v200:
      - Pond water core zone (GeoJSON boundary or GPS + pond_radius_m)
      - Surrounding agricultural ring zone (buffer_m outside pond boundary)
      - Seasonal surface water persistence (NDWI > 0 & SCL == 6 frequency across valid scenes)
      - Optional Before vs After period observed changes (explicitly distinguished from causal proof)
    """
    if request.method == "OPTIONS":
        return jsonify({}), 200

    err = _ensure_gee()
    if err:
        return err

    try:
        data = request.get_json(silent=True) or {}
        pond_geometry = data.get("pond_geometry") or data.get("geometry")
        point = data.get("point")
        pond_radius_m = _parse_bounded_float(data.get("pond_radius_m"), 35.0, 10.0, 500.0, "pond_radius_m")
        buffer_m = _parse_bounded_float(data.get("buffer_m"), 200.0, 25.0, 2000.0, "buffer_m")
        start_date = data.get("start_date", "2020-01-01")
        end_date = data.get("end_date", "2020-12-31")
        max_cloud = _parse_bounded_float(data.get("max_cloud"), 30.0, 0.0, 100.0, "max_cloud")

        if not validate_date_range(start_date, end_date):
            return jsonify({"success": False, "error": "Invalid start_date / end_date range"}), 400

        before_range = data.get("before_range")
        after_range = data.get("after_range")
        if before_range is not None or after_range is not None:
            if (
                not isinstance(before_range, dict)
                or not isinstance(after_range, dict)
                or not validate_date_range(before_range.get("start_date"), before_range.get("end_date"))
                or not validate_date_range(after_range.get("start_date"), after_range.get("end_date"))
            ):
                return jsonify({"success": False, "error": "Invalid before_range or after_range dates"}), 400

        if pond_geometry:
            norm_pond = normalize_geojson_geometry(pond_geometry)
            if norm_pond.get("type") == "Point":
                coords = norm_pond["coordinates"]
                pond_geom = ee.Geometry.Point([float(coords[0]), float(coords[1])]).buffer(pond_radius_m)
                outer_geom = ee.Geometry.Point([float(coords[0]), float(coords[1])]).buffer(pond_radius_m + buffer_m)
            else:
                pond_geom = ee.Geometry(norm_pond)
                outer_geom = pond_geom.buffer(buffer_m)
        elif isinstance(point, dict) and point.get("lat") is not None and point.get("lng") is not None:
            lat = _parse_bounded_float(point["lat"], 0.0, -90.0, 90.0, "point.lat")
            lng = _parse_bounded_float(point["lng"], 0.0, -180.0, 180.0, "point.lng")
            pt = ee.Geometry.Point([lng, lat])
            pond_geom = pt.buffer(pond_radius_m)
            outer_geom = pt.buffer(pond_radius_m + buffer_m)
        else:
            return jsonify({"success": False, "error": "Provide pond_geometry GeoJSON or pond GPS point"}), 400

        surrounding_ring = outer_geom.difference(pond_geom)

        def summarize_zone(zone_geom, s_date, e_date):
            col = get_s2_collection(zone_geom, s_date, e_date, max_cloud)
            scene_count = int(col.size().getInfo() or 0)
            if scene_count == 0:
                return {"observation_count": 0, "NDVI": None, "NDWI": None, "NSMI": None, "water_persistence_pct": None}

            def add_water_flag(img):
                water_flag = img.select("NDWI").gt(0).And(img.select("SCL").eq(6)).rename("WATER_FLAG")
                return img.addBands(water_flag)

            flagged = col.map(add_water_flag)
            med = flagged.select(["NDVI", "NDWI"]).median()
            med_swir = flagged.select(["NSMI"]).median()
            water_freq = flagged.select("WATER_FLAG").mean().multiply(100.0)

            s10 = med.reduceRegion(ee.Reducer.mean(), zone_geom, scale=10, maxPixels=1e9, bestEffort=True).getInfo() or {}
            s20 = med_swir.reduceRegion(ee.Reducer.mean(), zone_geom, scale=20, maxPixels=1e9, bestEffort=True).getInfo() or {}
            wf = water_freq.reduceRegion(ee.Reducer.mean(), zone_geom, scale=10, maxPixels=1e9, bestEffort=True).getInfo() or {}

            def _r(v):
                return round(float(v), 4) if v is not None and math.isfinite(float(v)) else None

            return {
                "observation_count": scene_count,
                "NDVI": _r(s10.get("NDVI")),
                "NDWI": _r(s10.get("NDWI")),
                "NSMI": _r(s20.get("NSMI")),
                "water_persistence_pct": round(float(wf["WATER_FLAG"]), 2) if wf.get("WATER_FLAG") is not None else None,
            }

        pond_summary = summarize_zone(pond_geom, start_date, end_date)
        surrounding_summary = summarize_zone(surrounding_ring, start_date, end_date)
        landcover = get_worldcover_histogram(outer_geom, scale=10)

        before_after = None
        if isinstance(before_range, dict) and isinstance(after_range, dict):
            before_zone = summarize_zone(surrounding_ring, before_range["start_date"], before_range["end_date"])
            after_zone = summarize_zone(surrounding_ring, after_range["start_date"], after_range["end_date"])
            ndvi_delta = (
                round(after_zone["NDVI"] - before_zone["NDVI"], 4)
                if before_zone["NDVI"] is not None and after_zone["NDVI"] is not None
                else None
            )
            before_after = {
                "before": before_zone,
                "after": after_zone,
                "observed_surrounding_ndvi_delta": ndvi_delta,
                "causation_note": "Observed satellite spectral difference only; establishing causal pond impact requires hydrologic controls, rainfall normalization, and field verification.",
            }

        return jsonify({
            "success": True,
            "date_range": f"{start_date} to {end_date}",
            "max_cloud": max_cloud,
            "geometry_zones": {
                "excludes_pond_core": True,
                "buffer_m": buffer_m,
                "pond_radius_m": pond_radius_m,
            },
            "pond_zone": pond_summary,
            "surrounding_agriculture_zone": surrounding_summary,
            "landcover_esa_worldcover": landcover,
            "before_after_comparison": before_after,
            "data_source": S2_COLLECTION_ID,
        })

    except ValueError as ve:
        return jsonify({"success": False, "error": str(ve)}), 400
    except Exception as e:
        logger.error("Pond analysis failed: %s", e, exc_info=True)
        return jsonify({"success": False, "error": str(e)}), 500


# -------------------- RAG ANALYSIS & CHAT -------------------- #

def analyze_rag():
    try:
        body = request.get_json(silent=True) or {}
        data = body.get("data", [])
        if not isinstance(data, list) or len(data) == 0:
            return jsonify({"success": False, "error": "No timeseries data received"}), 400
        if len(data) > 10000:
            return jsonify({"success": False, "error": "Timeseries payload exceeds 10,000 rows"}), 400
        result = analyze_with_rag(data)
        return jsonify(result)
    except Exception as e:
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


def chat_rag():
    try:
        body = request.get_json(silent=True) or {}
        question = body.get("question", "")
        context = body.get("context", {})
        if not isinstance(question, str) or not question.strip():
            return jsonify({"success": False, "error": "Question missing"}), 400
        if len(question) > 2000:
            return jsonify({"success": False, "error": "Question exceeds 2000 characters"}), 400
        if context is not None and not isinstance(context, dict):
            return jsonify({"success": False, "error": "Context must be an object"}), 400
        result = chat_with_rag(context or {}, question.strip())
        return jsonify(result)
    except Exception as e:
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500