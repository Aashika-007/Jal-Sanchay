import datetime
import math
import os
import threading
import time
from collections import OrderedDict
from functools import wraps
from flask import g, jsonify, make_response, request

_LOCK = threading.Lock()
_MAX_KEYS = 10000
_WINDOW_STORE = OrderedDict()
_QUOTA_STORE = OrderedDict()


def _client_key():
    auth_user = getattr(g, "auth_user", None)
    if isinstance(auth_user, dict) and auth_user.get("uid"):
        return f"uid:{auth_user['uid']}"
    ip = (request.remote_addr or "unknown").strip()
    return f"ip:{ip}"


def rate_limit(name, max_requests, window_seconds=60, message=None):
    def decorator(func):
        @wraps(func)
        def wrapper(*args, **kwargs):
            if request.method == "OPTIONS":
                return func(*args, **kwargs)

            now = time.time()
            cutoff = now - window_seconds
            key = f"{name}:{_client_key()}"

            with _LOCK:
                if len(_WINDOW_STORE) >= _MAX_KEYS and key not in _WINDOW_STORE:
                    _WINDOW_STORE.popitem(last=False)

                timestamps = [t for t in _WINDOW_STORE.get(key, []) if t > cutoff]
                remaining = max(0, max_requests - len(timestamps))
                reset_sec = (
                    max(1, math.ceil(timestamps[0] + window_seconds - now))
                    if timestamps
                    else window_seconds
                )

                if len(timestamps) >= max_requests:
                    resp = make_response(
                        jsonify({
                            "success": False,
                            "error": message or "Too many requests. Please wait before retrying.",
                            "retry_after_seconds": reset_sec,
                        }),
                        429,
                    )
                    resp.headers["RateLimit-Limit"] = str(max_requests)
                    resp.headers["RateLimit-Remaining"] = "0"
                    resp.headers["RateLimit-Reset"] = str(reset_sec)
                    resp.headers["Retry-After"] = str(reset_sec)
                    return resp

                timestamps.append(now)
                _WINDOW_STORE[key] = timestamps
                _WINDOW_STORE.move_to_end(key)

            result = make_response(func(*args, **kwargs))
            result.headers["RateLimit-Limit"] = str(max_requests)
            result.headers["RateLimit-Remaining"] = str(max(0, remaining - 1))
            result.headers["RateLimit-Reset"] = str(reset_sec)
            return result

        return wrapper

    return decorator


def ai_quota_limit(default_daily_quota=100):
    try:
        configured = int(os.getenv("AI_DAILY_QUOTA", str(default_daily_quota)))
        daily_limit = configured if 5 <= configured <= 10000 else default_daily_quota
    except ValueError:
        daily_limit = default_daily_quota

    def decorator(func):
        @wraps(func)
        def wrapper(*args, **kwargs):
            if request.method == "OPTIONS":
                return func(*args, **kwargs)

            now_utc = datetime.datetime.now(datetime.timezone.utc)
            day_key = now_utc.strftime("%Y-%m-%d")
            next_midnight = (now_utc + datetime.timedelta(days=1)).replace(
                hour=0, minute=0, second=0, microsecond=0
            )
            reset_sec = max(1, int((next_midnight - now_utc).total_seconds()))
            key = _client_key()

            with _LOCK:
                if len(_QUOTA_STORE) >= _MAX_KEYS and key not in _QUOTA_STORE:
                    _QUOTA_STORE.popitem(last=False)

                bucket = _QUOTA_STORE.get(key)
                if not bucket or bucket.get("day") != day_key:
                    bucket = {"day": day_key, "count": 0}

                if bucket["count"] >= daily_limit:
                    resp = make_response(
                        jsonify({
                            "success": False,
                            "error": f"Daily AI usage quota ({daily_limit} requests/day) exceeded. Resets at UTC midnight.",
                            "quota": {
                                "limit": daily_limit,
                                "remaining": 0,
                                "reset_seconds": reset_sec,
                                "day": day_key,
                            },
                        }),
                        429,
                    )
                    resp.headers["X-AI-Quota-Limit"] = str(daily_limit)
                    resp.headers["X-AI-Quota-Remaining"] = "0"
                    resp.headers["X-AI-Quota-Reset"] = str(reset_sec)
                    resp.headers["Retry-After"] = str(reset_sec)
                    return resp

                bucket["count"] += 1
                _QUOTA_STORE[key] = bucket
                _QUOTA_STORE.move_to_end(key)
                remaining = max(0, daily_limit - bucket["count"])

            result = make_response(func(*args, **kwargs))
            result.headers["X-AI-Quota-Limit"] = str(daily_limit)
            result.headers["X-AI-Quota-Remaining"] = str(remaining)
            result.headers["X-AI-Quota-Reset"] = str(reset_sec)
            return result

        return wrapper

    return decorator
