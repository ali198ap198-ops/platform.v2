# The Fältkoll API. Built by docker-compose.yml; see docs/drift.md.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# DejaVu fonts for the PDFs (PDF_FONT_DIR): the service report and the
# invoice basis need Swedish characters and bold text.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install -r requirements.txt && pip check

# Uploaded files live in /app/storage, a volume in docker-compose.yml.
RUN useradd --system --uid 10001 --home-dir /app --shell /usr/sbin/nologin faltkoll \
    && mkdir -p /app/storage \
    && chown faltkoll:faltkoll /app/storage

COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app

USER faltkoll
EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "-c", "import sys, urllib.request; sys.exit(urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4).status != 200)"]

# Proxy headers are read by app/core/client_ip.py (TRUSTED_PROXY_HOPS),
# not by uvicorn. The number of worker processes is WEB_CONCURRENCY.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-server-header"]
