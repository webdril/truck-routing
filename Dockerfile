# syntax=docker/dockerfile:1

# 1. Build the React app.
FROM node:24-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2. Django serves the API and the built app (WhiteNoise) under gunicorn.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FRONTEND_DIST=/app/frontend_dist
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=frontend /frontend/dist /app/frontend_dist
RUN useradd --system --no-create-home app
USER app
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=6s --start-period=15s --retries=3 CMD ["python", "healthcheck.py"]
# One worker: the cache is in-process (locmem). Add Redis before adding workers.
CMD ["gunicorn", "config.wsgi", "--workers", "1", "--threads", "8", "--bind", "0.0.0.0:8000", \
     "--timeout", "60", "--access-logfile", "-"]
