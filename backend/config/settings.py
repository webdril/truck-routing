"""Django settings. Every deploy-specific value comes from the environment."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _env_list(name):
    return [v.strip() for v in os.environ.get(name, "").split(",") if v.strip()]


DEBUG = os.environ.get("DEBUG", "0") == "1"

SECRET_KEY = os.environ.get("SECRET_KEY", "")
if not SECRET_KEY:
    if not DEBUG:
        raise RuntimeError("SECRET_KEY must be set when DEBUG is off")
    SECRET_KEY = "dev-only-insecure-key"

ALLOWED_HOSTS = _env_list("ALLOWED_HOSTS") or (["localhost", "127.0.0.1"] if DEBUG else [])
CSRF_TRUSTED_ORIGINS = [f"https://{h}" for h in ALLOWED_HOSTS if not h.startswith(".")]

HERE_API_KEY = os.environ.get("HERE_API_KEY", "")

# Caddy terminates TLS and sets X-Forwarded-Proto. Caddy also does the HTTP->HTTPS
# redirect, so Django does not, which keeps the container health check on plain HTTP.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
# Short HSTS until the deploy has run for a while; raise it later. Django only sends it on HTTPS.
SECURE_HSTS_SECONDS = 0 if DEBUG else 3600
# W008: Caddy redirects HTTP to HTTPS. W005/W021: the host is a cloudapp.azure.com name,
# so no includeSubDomains or preload.
SILENCED_SYSTEM_CHECKS = ["security.W008", "security.W005", "security.W021"]

INSTALLED_APPS = [
    "rest_framework",
    "trips",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# No accounts and no saved trips, so no database.
DATABASES = {}

# One gunicorn worker shares this in-process cache across its threads.
# Do not add workers without moving this to Redis.
CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "truck-routing"}}

# The React build is served from the site root by WhiteNoise.
FRONTEND_DIST = Path(os.environ.get("FRONTEND_DIST", BASE_DIR.parent / "frontend" / "dist"))
WHITENOISE_ROOT = FRONTEND_DIST if FRONTEND_DIST.is_dir() else None
WHITENOISE_INDEX_FILE = True
WHITENOISE_IMMUTABLE_FILE_TEST = lambda path, url: url.startswith("/assets/")  # Vite hashes these
STATIC_URL = "/static/"

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "trips.errors.handler",
    # Caddy replaces X-Forwarded-For with the real client IP, so trust exactly one proxy.
    "NUM_PROXIES": 1,
    # Loose enough for a reviewer: autocomplete is debounced, and one analysis is one click.
    "DEFAULT_THROTTLE_RATES": {"places": "120/min", "analyze_burst": "10/min", "analyze_daily": "150/day",
                               "heatmap": "30/min"},
}

USE_TZ = True
TIME_ZONE = "UTC"

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    # Every log line passes through one handler, which removes the HERE key.
    "filters": {"redact": {"()": "config.log_filters.RedactSecrets"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "filters": ["redact"]}},
    "root": {"handlers": ["console"], "level": "INFO"},
    "loggers": {
        # Django's default handlers would bypass the filter (its console handler prints in DEBUG).
        "django": {"handlers": ["console"], "level": "INFO", "propagate": False},
        # httpx logs full request URLs at INFO, and HERE URLs carry the API key.
        "httpx": {"level": "WARNING"},
        "httpcore": {"level": "WARNING"},
    },
}
