"""Real loopback Redis + BullMQ + Express + FastAPI acceptance; Prisma fixture only."""
import argparse
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
REPORTS = Path(os.environ.get("SIMULATION_TEST_REPORT_DIR",str(ROOT / "reports" / "phase2_stage2"))).resolve()

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        return s.getsockname()[1]

def ping_redis(port):
    try:
        with socket.create_connection(("127.0.0.1",port),timeout=.4) as s:
            s.sendall(b"*1\r\n$4\r\nPING\r\n")
            return s.recv(128).startswith(b"+PONG")
    except OSError:
        return False

def wait_redis(port,proc=None):
    for _ in range(100):
        if proc is not None and proc.poll() is not None:
            raise RuntimeError("Redis process exited.")
        if ping_redis(port):
            return
        time.sleep(.1)
    raise RuntimeError("Local Redis did not become ready.")

def run_acceptance(port):
    ml_port=free_port()
    # Reserve the unavailable endpoint port during the test, but do not listen.
    with socket.socket() as unavailable:
        unavailable.bind(("127.0.0.1",0))
        bad_port=unavailable.getsockname()[1]
        env={**os.environ,"GEMINI_API_KEY":"fixture-only","RAZORPAY_KEY_ID":"","RAZORPAY_KEY_SECRET":"",
             "RAZORPAY_WEBHOOK_SECRET":"fixture-only","ADMIN_API_SECRET":"fixture-only",
             "DATABASE_URL":"postgresql://fixture:fixture@127.0.0.1:1/recovery_fixture",
             "SIMULATION_QUEUE_ENABLED":"true","SIMULATION_QUEUE_NAME":"stage2_test_"+uuid.uuid4().hex[:12],
             "SIMULATION_REDIS_URL":f"redis://127.0.0.1:{port}/0",
             "SIMULATION_UNAVAILABLE_REDIS_URL":f"redis://127.0.0.1:{bad_port}/0",
             "SIMULATION_QUEUE_TIMEOUT_MS":"3000","ML_SERVICE_URL":f"http://127.0.0.1:{ml_port}",
             "ML_TIMEOUT_MS":"2500","PHASE2_DISPOSABLE_REDIS":"yes","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE":"true",
             "OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2"}
        with (REPORTS/"redis_acceptance_uvicorn.log").open("w") as log:
            ml=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(ml_port)],
                cwd=ROOT,stdout=log,stderr=log,env=env)
            try:
                for _ in range(100):
                    if ml.poll() is not None:raise RuntimeError("FastAPI process exited.")
                    try:
                        with urllib.request.urlopen(env["ML_SERVICE_URL"]+"/health",timeout=.3) as r:
                            if r.status==200:break
                    except OSError:time.sleep(.15)
                else:raise RuntimeError("FastAPI did not become ready.")
                subprocess.run(["node","--import","tsx","backend/scripts/phase2Stage2Redis.ts"],cwd=REPO,
                               env=env,check=True,timeout=120)
            finally:
                ml.terminate()
                try:ml.wait(timeout=10)
                except subprocess.TimeoutExpired:ml.kill();ml.wait()

def verify_broker_restart(port,restart):
    env={**os.environ,"PHASE2_DISPOSABLE_REDIS":"yes","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE":"true",
         "SIMULATION_REDIS_URL":f"redis://127.0.0.1:{port}/0",
         "SIMULATION_QUEUE_NAME":"stage2_restart_"+uuid.uuid4().hex[:12],
         "STAGE2_RESTART_JOB_ID":"sim_"+str(uuid.uuid4()),
         "SIMULATION_QUEUE_TIMEOUT_MS":"3000"}
    script=["node","--import","tsx","backend/scripts/phase2Stage2RedisRestart.ts"]
    subprocess.run(script+["enqueue"],cwd=REPO,env=env,check=True,timeout=20)
    restart()
    wait_redis(port)
    subprocess.run(script+["check"],cwd=REPO,env=env,check=True,timeout=20)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--redis-binary",help="Local redis-server executable; start only a disposable instance")
    args=p.parse_args()
    REPORTS.mkdir(parents=True,exist_ok=True)
    if args.redis_binary:
        binary=shutil.which(args.redis_binary) or str(Path(args.redis_binary).resolve())
        port=free_port()
        subprocess.run([binary,"--version"],check=True,timeout=10)
        with tempfile.TemporaryDirectory(prefix="recovery_stage2_redis_") as data, (REPORTS/"redis_server.log").open("w") as log:
            def start_redis():
                return subprocess.Popen([binary,"--bind","127.0.0.1","--protected-mode","yes","--port",str(port),
                    "--dir",data,"--save","","--appendonly","yes","--appendfsync","everysec","--maxmemory-policy","noeviction"],
                    stdout=log,stderr=log)
            def stop_redis(proc):
                if proc.poll() is None:
                    proc.terminate()
                    try:proc.wait(timeout=10)
                    except subprocess.TimeoutExpired:proc.kill();proc.wait()
            redis=start_redis()
            def restart():
                nonlocal redis
                stop_redis(redis)
                if redis.returncode!=0:raise RuntimeError("Redis did not shut down cleanly.")
                redis=start_redis()
            try:
                wait_redis(port,redis);run_acceptance(port)
                verify_broker_restart(port,restart)
            finally:stop_redis(redis)
        return
    if not shutil.which("docker"):
        print("Docker unavailable; provide a local redis-server executable with --redis-binary.",file=sys.stderr)
        raise SystemExit(2)
    if ping_redis(56379):raise RuntimeError("Port 56379 already in use; refusing to touch existing Redis.")
    with socket.socket() as s:
        s.bind(("127.0.0.1",56379))
    compose=["docker","compose","-p","recovery_stage2_"+uuid.uuid4().hex[:12],"-f",str(REPO/"compose.stage2-test.yml")]
    try:
        subprocess.run(compose+["up","-d","--wait"],check=True,timeout=180)
        wait_redis(56379)
        run_acceptance(56379)
        verify_broker_restart(56379,lambda:subprocess.run(compose+["restart","redis"],check=True,timeout=60))
    finally:
        subprocess.run(compose+["down","--volumes"],check=True,timeout=60)

if __name__=="__main__":main()
