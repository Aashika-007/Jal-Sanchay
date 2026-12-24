import ee
from utils.helpers import exclusive_end_date

S2_COLLECTION_ID = "COPERNICUS/S2_SR_HARMONIZED"
WORLDCOVER_COLLECTION_ID = "ESA/WorldCover/v200"

INDEX_METADATA = {
    "NDVI": {
        "bands": ["B8", "B4"],
        "formula": "(B8 - B4) / (B8 + B4)",
        "native_resolution_m": 10,
        "description": "Normalized Difference Vegetation Index (10m NIR/Red)",
    },
    "NDWI": {
        "bands": ["B3", "B8"],
        "formula": "(B3 - B8) / (B3 + B8)",
        "native_resolution_m": 10,
        "description": "McFeeters Normalized Difference Water Index (10m Green/NIR)",
    },
    "NSMI": {
        "bands": ["B11", "B12"],
        "formula": "(B11 - B12) / (B11 + B12)",
        "native_resolution_m": 20,
        "description": "Normalized Shortwave Moisture Index (20m SWIR1/SWIR2 surface/canopy water sensitivity; not direct root-zone soil moisture)",
    },
    "TRUE_COLOR": {
        "bands": ["B4", "B3", "B2"],
        "formula": "[B4, B3, B2]",
        "native_resolution_m": 10,
        "description": "Sentinel-2 L2A True Color Surface Reflectance (10m RGB)",
    },
}

WORLDCOVER_LABELS = {
    10: "Tree cover",
    20: "Shrubland",
    30: "Grassland",
    40: "Cropland",
    50: "Built-up",
    60: "Bare / sparse vegetation",
    70: "Snow and ice",
    80: "Permanent water bodies",
    90: "Herbaceous wetland",
    95: "Mangroves",
    100: "Moss and lichen",
}


def mask_s2_clouds_scl(image):
    """
    Consistent pixel-level cloud, shadow, and cirrus mask for COPERNICUS/S2_SR_HARMONIZED.
    Retains ONLY clear SCL classes:
      - 4: Vegetation
      - 5: Bare soil
      - 6: Water
    AND excludes pixels flagged by QA60 opaque cloud (bit 10) or cirrus (bit 11).
    Excludes cloud shadows (3), medium/high clouds (8, 9), cirrus (10),
    snow/ice (11), saturated/defective (1), dark areas (2), and unclassified (7).
    """
    scl = image.select("SCL")
    good_scl = scl.eq(4).Or(scl.eq(5)).Or(scl.eq(6))
    has_qa60 = image.bandNames().contains("QA60")
    qa_clear = ee.Image(
        ee.Algorithms.If(
            has_qa60,
            image.select("QA60").bitwiseAnd(1 << 10).eq(0).And(
                image.select("QA60").bitwiseAnd(1 << 11).eq(0)
            ),
            ee.Image.constant(1),
        )
    )
    return image.updateMask(good_scl.And(qa_clear)).copyProperties(image, image.propertyNames())


def add_spectral_indices(image):
    """
    Calculates spectral indices directly from Sentinel-2 L2A Surface Reflectance bands:
      - NDVI (10m): (B8 - B4) / (B8 + B4)
      - NDWI (10m, McFeeters): (B3 - B8) / (B3 + B8)
      - NSMI (20m): (B11 - B12) / (B11 + B12)
    """
    ndvi = image.normalizedDifference(["B8", "B4"]).rename("NDVI")
    ndwi = image.normalizedDifference(["B3", "B8"]).rename("NDWI")
    nsmi = image.normalizedDifference(["B11", "B12"]).rename("NSMI")
    return image.addBands([ndvi, ndwi, nsmi]).copyProperties(image, image.propertyNames())


def get_s2_raw_collection(geom, start_date, end_date):
    """
    Retrieves Sentinel-2 collection filtered by AOI and inclusive date window.
    """
    end_exclusive = exclusive_end_date(end_date)
    return (
        ee.ImageCollection(S2_COLLECTION_ID)
        .filterBounds(geom)
        .filterDate(start_date, end_exclusive)
    )


def get_s2_collection(geom, start_date, end_date, max_cloud):
    """
    Retrieves Sentinel-2 L2A collection with exact AOI, inclusive date range,
    user CLOUDY_PIXEL_PERCENTAGE threshold, SCL clear-pixel mask, and spectral indices.
    """
    cloud_limit = max(0.0, min(100.0, float(max_cloud)))
    return (
        get_s2_raw_collection(geom, start_date, end_date)
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", cloud_limit))
        .map(mask_s2_clouds_scl)
        .map(add_spectral_indices)
    )


def get_worldcover_histogram(geom, scale=10):
    """
    Extracts actual ESA WorldCover v200 (10m) land-cover pixel histogram over the AOI.
    """
    wc = ee.ImageCollection(WORLDCOVER_COLLECTION_ID).first().select("Map")
    hist = wc.reduceRegion(
        reducer=ee.Reducer.frequencyHistogram(),
        geometry=geom,
        scale=scale,
        maxPixels=1e9,
        bestEffort=True,
    ).get("Map")
    raw_hist = hist.getInfo() if hist is not None else {}
    if not isinstance(raw_hist, dict):
        return []
    total = sum(float(v) for v in raw_hist.values()) or 1.0
    classes = []
    for k, count in raw_hist.items():
        code = int(float(k))
        c_val = float(count)
        classes.append({
            "code": code,
            "label": WORLDCOVER_LABELS.get(code, f"Class {code}"),
            "pixel_count": round(c_val, 1),
            "percentage": round((c_val / total) * 100.0, 2),
        })
    classes.sort(key=lambda x: x["pixel_count"], reverse=True)
    return classes