#!/usr/bin/env bash
set -Eeuo pipefail
cd /app
# No local fixture, old payment credentials or unconfirmed database are permitted.
npm run render:check
node node_modules/prisma/build/index.js migrate deploy

ml=""
api=""
cleanup(){
  trap - EXIT
  if [ -n "$api" ]; then kill -TERM "$api" 2>/dev/null || true; fi
  if [ -n "$ml" ]; then kill -TERM "$ml" 2>/dev/null || true; fi
  if [ -n "$api" ]; then wait "$api" 2>/dev/null || true; fi
  if [ -n "$ml" ]; then wait "$ml" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
(cd /app/ml-service && exec python -m uvicorn app.main:app --host 127.0.0.1 --port 8001 --no-access-log --workers 1) &
ml=$!
# Do not start the public API until the exact locked ML model reports readiness.
python - <<'PY_WAIT'
import json,time,urllib.request
for _ in range(120):
    try:
        with urllib.request.urlopen("http://127.0.0.1:8001/health", timeout=1) as r:
            data=json.load(r)
            if (data["status"]=="ready" and data["artifact_sha256"]=="67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e"
                and data["model_version"]=="recovery-probability-v1.0.0"):
                print("Locked synthetic ML model ready",flush=True)
                break
    except (OSError,ValueError,KeyError):pass
    time.sleep(.5)
else:raise SystemExit("Locked ML model startup failed")
PY_WAIT
node --import tsx backend/combinedServer.ts &
api=$!
# A crashed child terminates the container so the platform can restart it.
wait -n "$api" "$ml"
exit 1
