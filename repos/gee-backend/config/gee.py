import ee
import json
import os
import tempfile
import logging
import threading

logger = logging.getLogger(__name__)

_gee_initialized = False
_gee_error = None
_gee_project = None
_gee_lock = threading.Lock()


def init_earth_engine(force=False):
    """
    Initializes Google Earth Engine from service account credentials.
    Returns True if initialized, False otherwise (storing honest error details).
    """
    global _gee_initialized, _gee_error, _gee_project

    if _gee_initialized and not force:
        return True

    with _gee_lock:
        if _gee_initialized and not force:
            return True

        _gee_error = None
        try:
            sa_raw = (os.environ.get("GEE_SERVICE_ACCOUNT_JSON") or "").strip()
            env_project = (os.environ.get("GEE_PROJECT_ID") or os.environ.get("GOOGLE_CLOUD_PROJECT") or "").strip()
            key_path = None
            sa_info = None

            if sa_raw:
                if sa_raw.startswith("{"):
                    sa_info = json.loads(sa_raw)
                    with tempfile.NamedTemporaryFile(
                        mode="w+", suffix=".json", delete=False, encoding="utf-8"
                    ) as f:
                        f.write(sa_raw)
                        key_path = f.name
                elif os.path.exists(sa_raw):
                    key_path = sa_raw
                    with open(key_path, "r", encoding="utf-8") as f:
                        sa_info = json.load(f)
                else:
                    raise FileNotFoundError("GEE_SERVICE_ACCOUNT_JSON is neither valid JSON nor an existing file path.")
            else:
                candidate = (
                    os.environ.get("GEE_KEY_FILE")
                    or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
                    or "gee-api.json"
                )
                if not os.path.exists(candidate):
                    raise FileNotFoundError(
                        "Earth Engine credentials not configured. Set GEE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS."
                    )
                key_path = candidate
                with open(key_path, "r", encoding="utf-8") as f:
                    sa_info = json.load(f)

            project_id = env_project or (sa_info or {}).get("project_id") or None
            client_email = (sa_info or {}).get("client_email")

            credentials = ee.ServiceAccountCredentials(
                email=client_email,
                key_file=key_path,
            )

            if project_id:
                ee.Initialize(credentials, project=project_id)
            else:
                ee.Initialize(credentials)

            _gee_project = project_id
            _gee_initialized = True
            _gee_error = None
            logger.info("Earth Engine initialized using service account (project=%s).", project_id)
            return True

        except Exception as e:
            _gee_initialized = False
            _gee_error = str(e)
            logger.error("Error initializing Earth Engine: %s", e, exc_info=True)
            return False


def get_gee_status():
    return {
        "initialized": _gee_initialized,
        "project": _gee_project,
        "error": _gee_error,
    }