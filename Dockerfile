FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libxml2-dev libxslt1-dev && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv
COPY pyproject.toml README.md ./
COPY backend/ ./backend/
COPY --from=frontend-builder /app/backend/tgscrape/static ./backend/tgscrape/static
RUN uv pip install --system .

EXPOSE 8765
ENV HOST=0.0.0.0
ENV PORT=8765
ENV DATA_DIR=/app/data
# IMPORTANT: Set API_TOKEN to a strong secret whenever exposing port 8765 beyond 127.0.0.1!
ENV API_TOKEN=""
ENV SAFETY_PRESET=safe
VOLUME ["/app/data"]

CMD ["tgscrape", "serve", "--host", "0.0.0.0", "--port", "8765"]
