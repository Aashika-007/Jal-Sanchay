from dotenv import load_dotenv
load_dotenv()

import logging
import os
from flask import Flask, jsonify, request
from flask_cors import CORS
from config.database import init_database
from config.gee import init_earth_engine, get_gee_status
from routes.satellite_routes import satellite_bp
from routes.auth_routes import auth_bp

logger = logging.getLogger(__name__)


def _parse_allowed_origins():
    raw = ",".join(
        part
        for part in [
            os.getenv("ALLOWED_ORIGINS", ""),
            os.getenv("APP_URL", ""),
        ]
        if part
    )
    origins = []
    for item in raw.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned and cleaned != "*":
            origins.append(cleaned)
    if not origins:
        origins = ["http://localhost:3000", "http://127.0.0.1:3000"]
    return origins


def create_app():
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024  # 2 MB max payload
    app.config["JSON_SORT_KEYS"] = False
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    if os.getenv("FLASK_ENV", "production").lower() == "production":
        app.config["SESSION_COOKIE_SECURE"] = True

    allowed_origins = _parse_allowed_origins()
    CORS(
        app,
        resources={
            r"/api/*": {
                "origins": allowed_origins,
                "methods": ["GET", "POST", "OPTIONS"],
                "allow_headers": ["Content-Type", "Authorization"],
                "max_age": 600,
                "supports_credentials": False,
            }
        },
    )

    @app.after_request
    def add_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["X-DNS-Prefetch-Control"] = "off"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    app.register_blueprint(satellite_bp)
    app.register_blueprint(auth_bp)

    try:
        init_database()
    except Exception as db_err:
        logger.warning("MongoDB not initialized on startup: %s", db_err)

    init_earth_engine()

    @app.route("/", methods=["GET"])
    def index():
        return jsonify({
            "status": "success",
            "message": "Jal Sanchay Google Earth Engine API",
            "earth_engine": get_gee_status(),
            "available_routes": [
                "/api/health",
                "/api/composite",
                "/api/timeseries",
                "/api/download/geotiff",
                "/api/pond/analyze",
                "/api/analyze",
                "/api/chat",
            ],
        })

    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    is_prod = os.environ.get("FLASK_ENV", "production").lower() == "production"
    debug_flag = (not is_prod) and (os.environ.get("FLASK_DEBUG", "false").lower() == "true")
    app.run(host="0.0.0.0", port=port, debug=debug_flag)