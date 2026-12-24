"""Run real Stage 4 fault-injection acceptance against disposable native PostgreSQL and Redis."""
import argparse
import os
import sys
import shutil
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
REPORTS=Path(os.environ.get("SIMULATION_TEST_REPORT_DIR",str(ROOT/"reports"/"phase2_stage4"))).resolve()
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
    with tempfile.TemporaryDirectory(prefix="stage4_local_") as temp:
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
                env={**os.environ,"GEMINI_API_KEY":"fixture-only","RAZORPAY_KEY_ID":"","RAZORPAY_KEY_SECRET":"","RAZORPAY_WEBHOOK_SECRET":"fixture-only","ADMIN_API_SECRET":"stage3-fixture-only","PHASE2_DISPOSABLE_POSTGRES":"yes","PHASE2_DISPOSABLE_REDIS":"yes","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE":"false","STAGE4_REDIS_BINARY":str(redis),"STAGE4_REDIS_DIR":temp,"SIMULATION_WORKER_CONCURRENCY":"2","SIMULATION_RECONCILE_MS":"100","SIMULATION_BACKOFF_BASE_MS":"300","SIMULATION_BACKOFF_CAP_MS":"900","SIMULATION_JOB_LEASE_MS":"5000","SIMULATION_CIRCUIT_THRESHOLD":"2","SIMULATION_CIRCUIT_COOLDOWN_MS":"1200","SIMULATION_CIRCUIT_PROBE_MS":"3000","SIMULATION_QUEUE_ENABLED":"true","SIMULATION_QUEUE_NAME":"stage4_test_"+uuid.uuid4().hex[:12],"SIMULATION_REDIS_URL":f"redis://127.0.0.1:{port}/0","SIMULATION_QUEUE_TIMEOUT_MS":"3000","ML_SERVICE_URL":f"http://127.0.0.1:{mlport}","ML_TIMEOUT_MS":"2500","OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2","TZ":"UTC"}
                m=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(mlport)],cwd=ROOT,env=env,stdout=ml,stderr=ml)
                for _ in range(100):
                    if m.poll() is not None:raise RuntimeError("FastAPI exited")
                    try:
                        with urllib.request.urlopen(env["ML_SERVICE_URL"]+"/health",timeout=.3) as response:
                            if response.status==200:break
                    except OSError:time.sleep(.15)
                else:raise RuntimeError("FastAPI startup timeout")
                failed=[]
                for stage in (4,):
                    db=f"recovery_stage{stage}_test"
                    pgcmd("createdb","-h","127.0.0.1","-p","55432","-U","recovery_test",db)
                    settings={**env,"DATABASE_URL":f"postgresql://recovery_test:disposable_local_only@127.0.0.1:55432/{db}?schema=public"}
                    if stage==1:settings.update(SIMULATION_QUEUE_ENABLED="false",SIMULATION_LEGACY_FIXTURE_MODE="true")
                    with (REPORTS/f"stage{stage}_migration.log").open("w") as log:
                        subprocess.run(["node","node_modules/prisma/build/index.js","migrate","deploy"],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=90)
                    script="phase2Stage4PostgresRedis.ts"
                    with (REPORTS/f"stage{stage}_acceptance.log").open("w") as log:
                        result=subprocess.run(["node","--import","tsx","backend/scripts/"+script],cwd=REPO,env=settings,stdout=log,stderr=log,timeout=240)
                    if result.returncode:
                        print((REPORTS/f"stage{stage}_acceptance.log").read_text()[-8000:],flush=True)
                        # Preserve Stage 1's independent failure for inspection while testing Stage 3.
                        failed.append(stage)
                    else:print(f"Stage {stage} actual database acceptance passed",flush=True)
                if failed:raise RuntimeError(f"Actual database acceptance failed for stages {failed}")
                # Exercise the new migration with populated synthetic Stage 3 data,
                # not just fresh empty databases.
                migration_db="recovery_stage4_migration_test"
                pgcmd("createdb","-h","127.0.0.1","-p","55432","-U","recovery_test",migration_db)
                settings={**env,"DATABASE_URL":f"postgresql://recovery_test:disposable_local_only@127.0.0.1:55432/{migration_db}?schema=public"}
                # Prisma 7 reads the explicit migrations path from its config.
                # Keep the historical subset and its config together in a disposable
                # directory under REPO so Node can resolve the local Prisma package.
                with tempfile.TemporaryDirectory(prefix=".prisma-stage4-",dir=REPO) as prior_dir, (REPORTS/"populated_migration.log").open("w") as log:
                    prior=Path(prior_dir)/"prisma"
                    shutil.copytree(REPO/"prisma",prior,ignore=shutil.ignore_patterns("202612240002_phase2_reliability","202612240003_phase2_observability"))
                    config=Path(prior_dir)/"prisma.config.ts"
                    config.write_text('import { defineConfig } from "prisma/config";\nexport default defineConfig({schema:"prisma/schema.prisma",migrations:{path:"prisma/migrations"},datasource:{url:process.env.DATABASE_URL}});\n')
                    subprocess.run(["node","node_modules/prisma/build/index.js","migrate","deploy","--config",str(config)],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=90)
                    subprocess.run(["node","--import","tsx","backend/scripts/phase2Stage4Migration.ts","seed"],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=60)
                    subprocess.run(["node","node_modules/prisma/build/index.js","migrate","deploy"],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=90)
                    subprocess.run(["node","--import","tsx","backend/scripts/phase2Stage4Migration.ts","check"],cwd=REPO,env=settings,stdout=log,stderr=log,check=True,timeout=60)
                print("Populated Stage 3 migration acceptance passed",flush=True)

            finally:
                for proc in (m,r):
                    if proc is not None:
                        proc.terminate()
                        try:proc.wait(timeout=10)
                        except subprocess.TimeoutExpired:proc.kill();proc.wait()
                pgcmd("pg_ctl","-D",data,"-m","fast","-w","stop")
if __name__=="__main__":main()
