"""Stage 1 acceptance runner. Only a new isolated local test DB is ever used."""
import argparse
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
REPORTS = ROOT / "reports" / "phase2_stage1"
DB_URL = "postgresql://recovery_test:disposable_local_only@127.0.0.1:55432/recovery_stage1_test?schema=public"

def run_node(script, env, label):
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        port=s.getsockname()[1]
    url=f"http://127.0.0.1:{port}"
    with (REPORTS/f"{label}_uvicorn.log").open("w") as log:
        server=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(port)],
            cwd=ROOT,stdout=log,stderr=log,env={**env,"OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2"})
        try:
            for _ in range(100):
                if server.poll() is not None: raise RuntimeError("Uvicorn exited")
                try:
                    with urllib.request.urlopen(url+"/health", timeout=.3) as response:
                        if response.status==200: break
                except OSError: time.sleep(.15)
            else: raise RuntimeError("Uvicorn did not become ready")
            print("Actual FastAPI ready on loopback.",flush=True)
            subprocess.run(["node","--import","tsx",script],cwd=REPO,
                env={**env,"ML_SERVICE_URL":url,"ML_TIMEOUT_MS":"2500"},check=True,timeout=90)
        finally:
            server.terminate()
            try: server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill();server.wait()

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--postgres",action="store_true",help="Start a new disposable Docker database and run real DB acceptance")
    args=p.parse_args()
    REPORTS.mkdir(parents=True,exist_ok=True)
    # Avoid using live secrets, even if environment/.env exists.
    env={**os.environ,"GEMINI_API_KEY":"simulation-only",
         "RAZORPAY_KEY_ID":"","RAZORPAY_KEY_SECRET":"","RAZORPAY_WEBHOOK_SECRET":"synthetic-only",
         "ADMIN_API_SECRET":"simulation-only","DATABASE_URL":DB_URL,"SIMULATION_QUEUE_ENABLED":"false","SIMULATION_LEGACY_FIXTURE_MODE":"true"}
    if not args.postgres:
        run_node("backend/scripts/verifyLegacyIntegrationSmoke.ts",env,"fixture")
        return
    if not shutil.which("docker"):
        print("BLOCKED: Docker executable not available. Real PostgreSQL acceptance NOT RUN.",file=sys.stderr)
        raise SystemExit(2)
    subprocess.run(["docker","compose","version"],check=True,timeout=15)
    with socket.socket() as s:
        s.settimeout(.5)
        if s.connect_ex(("127.0.0.1",55432))==0:
            raise RuntimeError("Port 55432 already in use. Refusing to touch an existing database.")
    compose=["docker","compose","-p","recovery_stage1_"+uuid.uuid4().hex[:12],"-f",str(REPO/"compose.postgres-test.yml")]
    try:
        subprocess.run(compose+["up","-d","--wait"],check=True,timeout=180)
        prisma=REPO/"node_modules"/"prisma"/"build"/"index.js"
        subprocess.run(["node",str(prisma),"migrate","deploy"],cwd=REPO,env=env,check=True,timeout=90)
        run_node("backend/scripts/verifyPostgresPersistence.ts",{**env,"PHASE2_DISPOSABLE_POSTGRES":"yes"},"postgres")
    finally:
        # Random project name and tmpfs: cleanup only our own disposable database.
        subprocess.run(compose+["down","--volumes"],check=True,timeout=60)

if __name__=="__main__":
    main()
