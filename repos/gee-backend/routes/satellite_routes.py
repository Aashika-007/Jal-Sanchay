from flask import Blueprint
from controllers.satellite_controller import (
    health_check,
    api_health,
    composite,
    timeseries,
    download_geotiff,
    pond_analyze,
    analyze_rag,
    chat_rag,
)
from utils.firebase_auth import firebase_token_required
from utils.rate_limit import ai_quota_limit, rate_limit

satellite_bp = Blueprint("satellite", __name__)

# -------------------- HEALTH (Public probe, rate-limited) -------------------- #
satellite_bp.route("/health", methods=["GET"])(
    rate_limit("health", 120, 60)(health_check)
)
satellite_bp.route("/api/health", methods=["GET"])(
    rate_limit("api-health", 60, 60)(api_health)
)

# -------------------- PROTECTED SATELLITE APIs -------------------- #
satellite_bp.route("/api/composite", methods=["POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("satellite-composite", 45, 60)(composite)
    )
)
satellite_bp.route("/api/timeseries", methods=["POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("satellite-timeseries", 45, 60)(timeseries)
    )
)
satellite_bp.route("/api/download/geotiff", methods=["GET", "POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("satellite-geotiff", 30, 60)(download_geotiff)
    )
)
satellite_bp.route("/api/pond/analyze", methods=["POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("satellite-pond", 30, 60)(pond_analyze)
    )
)

# -------------------- PROTECTED RAG APIs -------------------- #
satellite_bp.route("/api/analyze", methods=["POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("ai-analyze", 15, 60)(
            ai_quota_limit(100)(analyze_rag)
        )
    )
)
satellite_bp.route("/api/chat", methods=["POST", "OPTIONS"])(
    firebase_token_required(
        rate_limit("ai-chat", 15, 60)(
            ai_quota_limit(100)(chat_rag)
        )
    )
)