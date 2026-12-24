import json
import os
from functools import wraps
from flask import g, jsonify, request
from google.auth.transport import requests as google_auth_requests
from google.oauth2 import id_token as google_id_token

_GOOGLE_REQUEST = google_auth_requests.Request()
_CACHED_PROJECT_ID = None


def resolve_firebase_project_id():
    global _CACHED_PROJECT_ID
    if _CACHED_PROJECT_ID:
        return _CACHED_PROJECT_ID

    env_id = (
        os.getenv("FIREBASE_PROJECT_ID")
        or os.getenv("VITE_FIREBASE_PROJECT_ID")
        or os.getenv("GOOGLE_CLOUD_PROJECT")
        or os.getenv("GEE_PROJECT_ID")
        or ""
    ).strip()
    if env_id:
        _CACHED_PROJECT_ID = env_id
        return env_id

    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.abspath(os.path.join(here, "..", "..", "..", "firebase-applet-config.json")),
        os.path.abspath(os.path.join(os.getcwd(), "firebase-applet-config.json")),
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
                pid = (cfg.get("projectId") or "").strip()
                if pid:
                    _CACHED_PROJECT_ID = pid
                    return pid
            except Exception:
                pass

    raise RuntimeError(
        "FIREBASE_PROJECT_ID is not configured and firebase-applet-config.json was not found."
    )


def firebase_token_required(func):
    @wraps(func)
    def wrapper(*args, **kwargs):
        if request.method == "OPTIONS":
            return func(*args, **kwargs)

        auth_header = (request.headers.get("Authorization") or "").strip()
        parts = auth_header.split()
        if len(parts) != 2 or parts[0].lower() != "bearer":
            return (
                jsonify({
                    "success": False,
                    "error": "Authentication required. Include a valid Firebase Bearer token.",
                }),
                401,
            )

        token = parts[1].strip()
        if not token or len(token) > 8192:
            return jsonify({"success": False, "error": "Invalid authentication token."}), 401

        try:
            project_id = resolve_firebase_project_id()
            claims = google_id_token.verify_firebase_token(
                token,
                _GOOGLE_REQUEST,
                audience=project_id,
            )
            if not claims or not claims.get("sub"):
                return jsonify({"success": False, "error": "Invalid Firebase token payload."}), 401

            firebase_meta = claims.get("firebase") or {}
            provider = firebase_meta.get("sign_in_provider") or "unknown"
            if provider == "password" and not claims.get("email_verified"):
                return (
                    jsonify({
                        "success": False,
                        "error": "Email verification is required before accessing protected endpoints.",
                    }),
                    403,
                )

            g.auth_user = {
                "uid": claims.get("sub"),
                "email": claims.get("email"),
                "email_verified": bool(claims.get("email_verified")),
                "provider": provider,
            }
        except ValueError as err:
            return (
                jsonify({
                    "success": False,
                    "error": f"Firebase token verification failed: {err}",
                }),
                401,
            )
        except Exception as err:
            return (
                jsonify({
                    "success": False,
                    "error": f"Authentication verification error: {err}",
                }),
                401,
            )

        return func(*args, **kwargs)

    return wrapper
