"""Run real Stage 5 operations and load acceptance against disposable native PostgreSQL and Redis."""
import argparse
import os
import sys
import tempfile
import subprocess
import time
import urllib.request
import uuid
from pathlib import Path
try:
    from .phase2_stage2_verify import free_port, wait_redis
except ImportError:
    from phase2_stage2_verify import free_port, wait_redis

ROOT=Path(__file__).resolve().parents[1]
REPO=ROOT.parent
REPORTS=Path(os.environ.get("SIMULATION_TEST_REPORT_DIR",str(ROOT/"reports"/"phase2_stage5"))).resolve()
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--postgres-bin-dir",required=True,type=Path)
    parser.add_argument("--redis-binary",required=True,type=Path)
    args=parser.parse_args()
    pg=args.postgres_bin_dir.resolve()
    redis=args.redis_binary.resolve()
    REPORTS.mkdir(parents=True,exist_ok=True)
    # Bind before starting to refuse a running existing instance.
    import socket
    with socket.socket() as guard:
        guard.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        guard.bind(("127.0.0.1",55432))
    with tempfile.TemporaryDirectory(prefix="stage5_local_") as temp:
        data=Path(temp)/"pg"
        port=free_port()
        mlport=free_port()
        def pgcmd(name,*args,**kwargs):
            return subprocess.run([str(pg/name),*map(str,args)],check=True,timeout=90,env={**os.environ,"PGHOST":"127.0.0.1"},**kwargs)
        pgcmd("initdb","-D",data,"-U","recovery_test","-A","trust","--no-locale","-E","UTF8",stdout=subprocess.DEVNULL)
        pgcmd("pg_ctl","-D",data,"-l",REPORTS/"postgres_runtime.log","-o","-h 127.0.0.1 -p 55432 -c unix_socket_directories=''","-w","start")
        r=None;m=None
        with (REPORTS/"redis_runtime.log").open("w") as rl,(REPORTS/"fastapi_runtime.log").open("w") as ml:
            try:
                env={**os.environ,"GEMINI_API_KEY":"fixture-only","RAZORPAY_KEY_ID":"","RAZORPAY_KEY_SECRET":"","RAZORPAY_WEBHOOK_SECRET":"fixture-only","ADMIN_API_SECRET":"stage5-fixture-only","PHASE2_DISPOSABLE_POSTGRES":"yes","PHASE2_DISPOSABLE_REDIS":"yes","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE":"false","STAGE5_REDIS_BINARY":str(redis),"STAGE5_REDIS_DIR":temp,"STAGE5_PG_CTL":str(pg/"pg_ctl"),"STAGE5_PG_DATA":str(data),"STAGE5_PG_LOG":str(REPORTS/"postgres_runtime.log"),"STAGE5_METRICS_JSON":str(REPORTS/"load_metrics.json"),"SIMULATION_WORKER_CONCURRENCY":"4","SIMULATION_RECONCILE_MS":"100","SIMULATION_BACKOFF_BASE_MS":"300","SIMULATION_BACKOFF_CAP_MS":"900","SIMULATION_JOB_LEASE_MS":"90000","SIMULATION_CIRCUIT_THRESHOLD":"2","SIMULATION_CIRCUIT_COOLDOWN_MS":"1200","SIMULATION_CIRCUIT_PROBE_MS":"3000","SIMULATION_QUEUE_ENABLED":"true","SIMULATION_QUEUE_NAME":"stage5_test_"+uuid.uuid4().hex[:12],"SIMULATION_REDIS_URL":f"redis://127.0.0.1:{port}/0","SIMULATION_QUEUE_TIMEOUT_MS":"3000","ML_SERVICE_URL":f"http://127.0.0.1:{mlport}","ML_TIMEOUT_MS":"2500","OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2","TZ":"UTC"}
                m=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(mlport)],cwd=ROOT,env=env,stdout=ml,stderr=ml)
                for _ in range(100):
                    if m.poll() is not None:raise RuntimeError("FastAPI exited")
                    try:
                        with urllib.request.urlopen(env["ML_SERVICE_URL"]+"/health",timeout=.3) as response:
                            if response.status==200:break
                    except OSError:time.sleep(.15)
                else:raise RuntimeError("FastAPI startup timeout")
                failed=[]
                for stage in (5,):
                    db=f"recovery_stage{stage}_test"
                    pgcmd("createdb","-h","127.0.0.1","-p","55432","-U","recovery_test",db)
                    settings={**env,"DATABASE_URL":f"postgresql://recovery_test:disposable_local_only@127.0.0.1:55432/{db}?schema=public"}
                    if stage==1:settings.update(SIMULATION_QUEUE_ENABLED="false",SIMULATION_LEGACY_FIXTURE_MODE="true")
                    with (REPORTS/f"stage{stage}_migration.log").open("w") as log:
                        subprocess.run(["node","node_modules/prisma/build/index.js","migrate","deploy"],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=90)
                    script="phase2Stage5Operations.ts"
                    with (REPORTS/f"stage{stage}_acceptance.log").open("w") as log:
                        result=subprocess.run(["node","--import","tsx","backend/scripts/"+script],cwd=REPO,env=settings,stdout=log,stderr=log,timeout=240)
                    if result.returncode:
                        print((REPORTS/f"stage{stage}_acceptance.log").read_text()[-8000:],flush=True)
                        # Preserve Stage 1's independent failure for inspection while testing Stage 3.
                        failed.append(stage)
                    else:print(f"Stage {stage} actual database acceptance passed",flush=True)
                if failed:raise RuntimeError(f"Actual database acceptance failed for stages {failed}")
            finally:
                for proc in (m,r):
                    if proc is not None:
                        proc.terminate()
                        try:proc.wait(timeout=10)
                        except subprocess.TimeoutExpired:proc.kill();proc.wait()
                pgcmd("pg_ctl","-D",data,"-m","fast","-w","stop")
if __name__=="__main__":main()
