# 股鰾貨幣 Web 檢視器：單一容器同時提供後端 API 與前端靜態檔。
#
# 這份 Dockerfile 刻意做成「不依賴任何平台」的通用形式：
# 連接埠與資料目錄都用環境變數，換平台時不需要改這裡。
#
#   連接埠：      GUP_PORT（平台通常會注入 PORT，這裡預設 8000）
#   資料目錄：    GUP_DATA_DIR（SQLite 會寫在 $GUP_DATA_DIR/market.db）
#   監聽位址：    GUP_HOST（容器內必須是 0.0.0.0）
#   跨來源來源：  GUP_CORS_ORIGINS（只有前端與後端分開部署時才需要）
#
# 建置：docker build -t gupiao-huobi .
# 執行：docker run -p 8000:8000 -v gupiao-data:/data gupiao-huobi

# ---------- 階段 1：建置前端 ----------
FROM node:20-bookworm-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# 不設 VITE_STATIC_DATA：容器版走同源 /api/…，不是靜態快照模式。
RUN npm run build

# ---------- 階段 2：執行環境 ----------
FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TZ=Asia/Taipei \
    GUP_HOST=0.0.0.0 \
    GUP_PORT=8000 \
    GUP_DATA_DIR=/data

WORKDIR /app

# curl 只給 HEALTHCHECK 用。
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend/ /app/backend/
COPY --from=frontend /build/frontend/dist /app/frontend/dist

# 非 root 執行；/data 是 SQLite 所在，目錄權限要給 appuser。
RUN useradd --create-home --uid 10001 appuser \
 && mkdir -p /data \
 && chown -R appuser:appuser /data /app
USER appuser

# SQLite 需要持久磁碟：平台的 ephemeral filesystem 會在重啟後清空，
# 這時請把 /data 掛到持久磁碟（或平台的 volume）。
VOLUME ["/data"]

EXPOSE 8000

# 平台多半注入 PORT（Render／Cloud Run／Railway…），GUP_PORT 是自己指定時的名稱。
# 兩個都認得，換平台不用改這裡。
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-${GUP_PORT:-8000}}/healthz" || exit 1

CMD ["sh", "-c", "exec uvicorn app.main:app --app-dir /app/backend --host ${GUP_HOST} --port ${PORT:-${GUP_PORT:-8000}}"]
