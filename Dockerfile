FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt ./
RUN python -m pip install --no-cache-dir --disable-pip-version-check -r requirements.txt

COPY agents.py tools.py server.py test_server.py ./
COPY data/claims.json data/policy.json ./data/
COPY mobile/ ./mobile/
RUN chmod -R a+rX,go-w /app
USER 10001:10001
EXPOSE 8080

# Render supplies the public URL and PORT at runtime. Use the exact configured origin elsewhere.
CMD ["sh", "-c", "export HAVEN_ORIGIN=\"${HAVEN_ORIGIN:-${RENDER_EXTERNAL_URL:-}}\"; exec python -m uvicorn server:app --host 0.0.0.0 --port \"${PORT:-8080}\" --workers 1 --no-proxy-headers --no-access-log"]
