"""Native disposable PostgreSQL + Redis + ML + CLI API/worker security acceptance."""
import argparse, json, os, secrets, subprocess, sys, tempfile, time, urllib.request, urllib.error, uuid, threading
from pathlib import Path
try:
    from .phase2_stage2_verify import free_port, wait_redis
except ImportError:
    from phase2_stage2_verify import free_port, wait_redis

ROOT=Path(__file__).resolve().parents[1]
REPO=ROOT.parent
REPORTS=Path(os.environ.get("SIMULATION_TEST_REPORT_DIR",str(ROOT/"reports"/"phase2_stage6"))).resolve()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--postgres-bin-dir",required=True,type=Path)
    parser.add_argument("--redis-binary",required=True,type=Path)
    parser.add_argument("--dashboard-e2e",action="store_true",help="Run actual HTTP-backed dashboard DOM acceptance")
    parser.add_argument("--combined",action="store_true",help="Exercise the combined API/worker process on isolated loopback resources and measure RSS")
    args=parser.parse_args()
    REPORTS.mkdir(parents=True,exist_ok=True)
    checks=[]
    def check(label,condition):
        if not condition:raise AssertionError(label)
        checks.append(label);print("PASS:",label,flush=True)
    with tempfile.TemporaryDirectory(prefix="stage6_local_") as temp:
        data=Path(temp)/"pg"
        pgport,rport,mlport,apiport,limitport=[free_port() for _ in range(5)]
        if len({pgport,rport,mlport,apiport,limitport})!=5:raise RuntimeError("Port collision")
        def pgcmd(name,*argv,**kwargs):
            return subprocess.run([str(args.postgres_bin_dir.resolve()/name),*map(str,argv)],check=True,timeout=90,**kwargs)
        pgcmd("initdb","-D",data,"-U","recovery_test","-A","trust","--no-locale","-E","UTF8",stdout=subprocess.DEVNULL)
        pgcmd("pg_ctl","-D",data,"-l",REPORTS/"postgres_runtime.log","-o",f"-h 127.0.0.1 -p {pgport} -c unix_socket_directories=''","-w","start")
        procs=[];files=[]
        operator=secrets.token_hex(32);viewer=secrets.token_hex(32)
        env={**os.environ,"GEMINI_API_KEY":"","RAZORPAY_KEY_ID":"","RAZORPAY_KEY_SECRET":"","RAZORPAY_WEBHOOK_SECRET":"",
             "ADMIN_API_SECRET":operator,"VIEWER_API_SECRET":viewer,"SIMULATION_LEGACY_FIXTURE_MODE":"false","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE":"false",
             "SIMULATION_QUEUE_ENABLED":"true","SIMULATION_QUEUE_NAME":"stage6_"+secrets.token_hex(6),"SIMULATION_SERVE_DASHBOARD":"true",
             "SIMULATION_REDIS_URL":f"redis://127.0.0.1:{rport}/0","ML_SERVICE_URL":f"http://127.0.0.1:{mlport}",
             "DATABASE_URL":f"postgresql://recovery_test:disposable_local_only@127.0.0.1:{pgport}/recovery_stage6_test?schema=public",
             "PORT":str(apiport),"CORS_ORIGIN":"http://localhost:5173,http://127.0.0.1:5173","SIMULATION_RATE_WINDOW_MS":"60000","SIMULATION_RATE_REQUESTS":"12000","SIMULATION_RATE_MUTATIONS":"600","SIMULATION_RATE_REJECTED":"30",
             "SIMULATION_WORKER_CONCURRENCY":"2","SIMULATION_RECONCILE_MS":"100","OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2"}
        def start(argv,name,cwd=REPO,settings=env):
            log=(REPORTS/(name+".log")).open("w");files.append(log)
            p=subprocess.Popen(argv,cwd=cwd,env=settings,stdout=log,stderr=log);procs.append(p);return p
        def request(path,token=None,method="GET",payload=None,headers=None,port=apiport):
            h=dict(headers or {})
            if token:h["Authorization"]="Bearer "+token
            if isinstance(payload,dict):payload=json.dumps(payload).encode();h.setdefault("Content-Type","application/json")
            req=urllib.request.Request(f"http://127.0.0.1:{port}"+path,data=payload,headers=h,method=method)
            try:
                with urllib.request.urlopen(req,timeout=10) as r:return r.status,r.headers,r.read()
            except urllib.error.HTTPError as r:return r.code,r.headers,r.read()
        def status(label,expected,*a,**kw):
            response=request(*a,**kw)
            check(f"{label} (HTTP {response[0]}, expected {expected})",response[0]==expected)
            return response
        def wait_api(port,proc):
            for _ in range(100):
                if proc.poll() is not None:raise RuntimeError("API startup failed")
                try:
                    if request("/api/session",operator,port=port)[0]==200:return
                except OSError:pass
                time.sleep(.12)
            raise RuntimeError("API startup timeout")
        memory_stop=threading.Event();memory_thread=None;rss_samples=[]
        try:
            pgcmd("createdb","-h","127.0.0.1","-p",pgport,"-U","recovery_test","recovery_stage6_test")
            with (REPORTS/"migrations.log").open("w") as log:
                subprocess.run(["node","node_modules/prisma/build/index.js","migrate","deploy"],cwd=REPO,env=env,check=True,timeout=90,stdout=log,stderr=log)
            redis=start([str(args.redis_binary.resolve()),"--bind","127.0.0.1","--protected-mode","yes","--port",str(rport),"--dir",temp,"--save","","--appendonly","no"],"redis_runtime");wait_redis(rport,redis)
            ml=start([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(mlport)],"fastapi_runtime",ROOT)
            for _ in range(100):
                if ml.poll() is not None:raise RuntimeError("ML startup failed")
                try:
                    with urllib.request.urlopen(env["ML_SERVICE_URL"]+"/health",timeout=.5) as r:
                        if r.status==200:break
                except OSError:time.sleep(.15)
            else:raise RuntimeError("ML startup timeout")
            cli=["node","--import","tsx","backend/server.ts"]
            for name,change in [("weak_operator",{"ADMIN_API_SECRET":"weak"}),("duplicate_roles",{"VIEWER_API_SECRET":operator}),("remote_ml",{"ML_SERVICE_URL":"http://external.invalid:8001"}),("remote_db",{"DATABASE_URL":"postgresql://user:pass@external.invalid:5432/recovery_demo"}),("legacy_fixture",{"SIMULATION_LEGACY_FIXTURE_MODE":"true"}),("external_credential",{"RAZORPAY_KEY_ID":"not-a-real-key"})]:
                result=subprocess.run(cli,cwd=REPO,env={**env,**change},capture_output=True,timeout=20)
                check("startup rejects "+name,result.returncode!=0 and b"Invalid local simulation configuration" in result.stderr and operator.encode() not in result.stderr)
            api=start(["node","--import","tsx","backend/combinedServer.ts"] if args.combined else cli,"api_runtime");wait_api(apiport,api)
            worker=api if args.combined else start(["node","--import","tsx","backend/queue/reliableWorker.ts"],"worker_runtime")
            if args.combined:
                check("combined readiness",request("/healthz")[0]==200)
                def monitor():
                    while not memory_stop.wait(.15):
                        try:
                            total=0
                            for pid in (api.pid,ml.pid):
                                status_text=Path(f"/proc/{pid}/status").read_text()
                                total+=int(next(line for line in status_text.splitlines() if line.startswith("VmRSS:")).split()[1])
                            rss_samples.append(total)
                        except (OSError,StopIteration):pass
                memory_thread=threading.Thread(target=monitor,daemon=True);memory_thread.start()
            for path in ["/api/session","/api/report","/api/audit-log","/api/operations","/api/eval-metrics","/api/baseline-report","/api/simulation-jobs/failed","/api/override-history/sim_00000000-0000-4000-8000-000000000000"]:
                status("anonymous denied "+path,401,path)
            role=status("viewer session",200,"/api/session",viewer);check("viewer role",json.loads(role[2])["role"]=="viewer")
            role=status("operator session",200,"/api/session",operator);check("operator role",json.loads(role[2])["role"]=="operator")
            check("security headers",role[1].get("X-Frame-Options")=="DENY" and role[1].get("X-Content-Type-Options")=="nosniff" and role[1].get("Cache-Control")=="no-store" and role[1].get("X-Powered-By") is None)
            status("viewer report",200,"/api/report",viewer)
            status("viewer operations",200,"/api/operations",viewer)
            key=str(uuid.uuid4())
            h={"Idempotency-Key":key}
            valid={"failureCode":"card_declined","amount":100000}
            status("viewer cannot admit",403,"/api/simulation-jobs",viewer,"POST",valid,h)
            status("invalid bearer",401,"/api/session","incorrect")
            status("untrusted origin blocked",403,"/api/report",operator,headers={"Origin":"http://untrusted.invalid"})
            allowed=status("allowed localhost preflight",204,"/api/simulation-jobs",method="OPTIONS",headers={"Origin":"http://localhost:5173","Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization,content-type,idempotency-key"})
            check("exact CORS allow origin",allowed[1].get("Access-Control-Allow-Origin")=="http://localhost:5173")
            status("wrong media type",415,"/api/simulation-jobs",operator,"POST",b"{}",{"Content-Type":"text/plain",**h})
            status("malformed JSON",400,"/api/simulation-jobs",operator,"POST",b"{",{"Content-Type":"application/json",**h})
            status("oversized JSON",413,"/api/simulation-jobs",operator,"POST",b'{"a":"'+b'x'*18000+b'"}',{"Content-Type":"application/json",**h})
            status("invalid idempotency key",400,"/api/simulation-jobs",operator,"POST",valid,{"Idempotency-Key":"invalid"})
            status("real input rejected",422,"/api/simulation-jobs",operator,"POST",{**valid,"isRealRazorpayObject":True},h)
            status("real webhook disabled",410,"/webhooks/razorpay",method="POST",payload={"event":"payment.failed"})
            status("external Q&A disabled",410,"/api/ask",operator,"POST",{"question":"what happened"})
            status("external payment links disabled",409,"/api/generate-test-link",operator,"POST",{})
            status("unknown endpoint",404,"/api/unknown",operator)
            response=status("operator admission",202,"/api/simulation-jobs",operator,"POST",valid,h)
            job=json.loads(response[2])["jobId"];path="/api/simulation-jobs/"+job
            duplicate=request("/api/simulation-jobs",operator,"POST",valid,h)
            check("idempotent duplicate same ID",duplicate[0] in (200,202) and json.loads(duplicate[2])["jobId"]==job)
            status("changed request conflicts",409,"/api/simulation-jobs",operator,"POST",{**valid,"amount":100001},h)
            for _ in range(150):
                if worker.poll() is not None:raise RuntimeError("worker exited")
                body=json.loads(request(path,viewer)[2])
                if body["status"]=="completed":break
                if body["status"]=="failed":raise AssertionError(body)
                time.sleep(.2)
            else:raise RuntimeError("workflow did not complete")
            check(("combined" if args.combined else "separate native")+" worker completed synthetic workflow",body["status"]=="completed")
            if args.combined:
                explanation=status("combined model explanation",200,"/api/model-explanation/"+job,viewer)
                check("combined explanation uses locked model",json.loads(explanation[2])["model_version"]=="recovery-probability-v1.0.0")
            action={"transactionId":job,"overrideAction":"mark_recovered","reason":"Synthetic verification only"}
            outcome={"transactionId":job,"eventType":"payment_link.expired"}
            status("viewer cannot change outcome",403,"/api/simulate-webhook-event",viewer,"POST",outcome)
            status("outcome unknown field rejected",400,"/api/simulate-webhook-event",operator,"POST",{**outcome,"unknown":True})
            status("non-synthetic outcome ID rejected",400,"/api/simulate-webhook-event",operator,"POST",{**outcome,"transactionId":"real_payment"})
            status("paid alias conflicting type rejected",400,"/api/simulate-webhook-pay",operator,"POST",outcome)
            status("viewer cannot override",403,"/api/override",viewer,"POST",action)
            status("unknown override field rejected",400,"/api/override",operator,"POST",{**action,"extra":1})
            status("real ID override rejected",400,"/api/override",operator,"POST",{**action,"transactionId":"real_payment"})
            status("operator synthetic override",200,"/api/override",operator,"POST",action)
            history=status("viewer sees override audit",200,"/api/override-history/"+job,viewer)
            check("one audited operator override",len(json.loads(history[2]))==1)
            report=status("read-only synthetic report",200,"/api/report",viewer)
            check("exactly one synthetic audit and zero real objects",json.loads(report[2])["total_events"]==1 and json.loads(report[2])["real_object_count"]==0)
            html=status("built local dashboard served",200,"/")
            check("dashboard strict local CSP","script-src 'self'" in html[1].get("Content-Security-Policy","") and b"Revenue Recovery Agent" in html[2])
            status("environment file unavailable",404,"/.env")
            for asset in (REPO/"dashboard/dist").rglob("*"):
                if asset.is_file():
                    raw=asset.read_bytes()
                    if any(x in raw for x in [operator.encode(),viewer.encode(),b"demo_secret_123",b"VITE_ADMIN_API_SECRET"]):raise AssertionError("Credential embedded in dashboard")
            check("built dashboard contains no configured or legacy token",True)
            limited=start(cli,"rate_api_runtime",settings={**env,"PORT":str(limitport),"SIMULATION_RATE_WINDOW_MS":"1000","SIMULATION_RATE_REJECTED":"2","SIMULATION_RATE_MUTATIONS":"2"})
            wait_api(limitport,limited)
            for i in range(2):status("unauth attempt "+str(i+1),401,"/api/session",port=limitport)
            rate=status("real HTTP rate limit",429,"/api/session",port=limitport)
            check("Retry-After supplied",int(rate[1]["Retry-After"])>=1)
            status("operator unaffected by anonymous limit",200,"/api/session",operator,port=limitport)
            time.sleep(1.1);status("rate limit resets",401,"/api/session",port=limitport)
            for i in range(2):status("bounded operator mutation "+str(i+1),409,"/api/generate-test-link",operator,"POST",{},port=limitport)
            status("operator mutation rate limited",429,"/api/generate-test-link",operator,"POST",{},port=limitport)
            status("viewer reads unaffected by mutation limit",200,"/api/session",viewer,port=limitport)
            if args.dashboard_e2e:
                status("model evidence denied without token",401,"/api/model-evidence")
                evidence=status("viewer sees locked model evidence",200,"/api/model-evidence",viewer)
                check("evidence is frozen synthetic model",json.loads(evidence[2])["scope"]=="offline_synthetic_benchmark")
                check("synthetic override never counts actual money",json.loads(report[2])["total_verified_revenue_recovered"]==0 and json.loads(report[2])["total_simulated_recovery"]>0)
                with (REPORTS/"dashboard_native_ui.log").open("w") as out:
                    subprocess.run(["node","node_modules/vitest/vitest.mjs","run","--config","vite.native.config.ts"],cwd=REPO/"dashboard",
                        env={**env,"RECOVERY_E2E_URL":f"http://127.0.0.1:{apiport}","RECOVERY_E2E_OPERATOR":operator,"RECOVERY_E2E_VIEWER":viewer},stdout=out,stderr=out,timeout=90,check=True)
            if args.combined:
                memory_stop.set()
                if memory_thread:memory_thread.join(timeout=2)
                if rss_samples:
                    peak=max(rss_samples)/1024
                    (REPORTS/"combined_memory.json").write_text(json.dumps({"sample_count":len(rss_samples),"peak_combined_rss_mib":peak,"scope":"Node API+worker and ML process RSS on local Linux, not cgroup or Render guarantee"},indent=2)+"\n")
                    print(f"Combined peak sampled RSS: {peak:.1f} MiB",flush=True)
            (REPORTS/"security_metrics.json").write_text(json.dumps({"passed":len(checks),"checks":checks,"runtime":"native disposable PostgreSQL, Redis, FastAPI, CLI API and CLI worker","production_audit":False},indent=2)+"\n")
            print(f"Stage 6: {len(checks)} acceptance checks passed",flush=True)
        finally:
            memory_stop.set()
            if memory_thread:memory_thread.join(timeout=2)
            for p in reversed(procs):
                if p.poll() is None:p.terminate()
                try:p.wait(timeout=12)
                except subprocess.TimeoutExpired:p.kill();p.wait()
            for f in files:f.close()
            pgcmd("pg_ctl","-D",data,"-m","fast","-w","stop")
if __name__=="__main__":main()
