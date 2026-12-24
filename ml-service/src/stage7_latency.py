"""Measure real loopback HTTP latency, serial warm calls, no external services."""
from __future__ import annotations
import json,os,platform,socket,subprocess,sys,time
from pathlib import Path
import httpx
import numpy as np
from .select_calibrated_model import read_json,LOCK
ROOT=Path(__file__).resolve().parents[1]
REPORTS=ROOT/"reports"

def sample(i=0):
    # Fixed representative in-contract contexts; no real data.
    sub=i%4==0
    return {"mode":"simulation","currency":"INR","discount_percent":15,
            "actions":["retry_payment","send_nudge","nudge_with_discount"]+(["reschedule_mandate"] if sub else []),
            "context":{"amount_paise":100000+i*13,"attempt_count":i%3,"diagnosis_confidence":.85,
              "hour_of_day_utc":i%24,"day_of_week_utc":"Monday","status":"failed",
              "failure_code":"mandate_failed" if sub else "card_declined",
              "root_cause":"mandate_failure" if sub else "card_decline",
              "payment_method":"emandate" if sub else "card","checkout_stage":"n/a","is_subscription":sub}}
def main():
    lock=read_json(LOCK)
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    url=f"http://127.0.0.1:{port}"
    with (REPORTS/"stage7_latency_server.log").open("w") as log:
        server=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(port)],
              cwd=ROOT,stdout=log,stderr=log,env={**os.environ,"OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2"})
        try:
            with httpx.Client(base_url=url,timeout=4,trust_env=False) as c:
                for _ in range(150):
                    if server.poll() is not None:raise RuntimeError("Server exited")
                    try:
                        r=c.get("/health")
                        if r.status_code==200:break
                    except httpx.HTTPError:pass
                    time.sleep(.1)
                else:raise RuntimeError("Service unavailable")
                assert r.json()["artifact_sha256"]==lock["artifact_sha256"]
                results={}
                samples=[]
                for name,path,count,batch in [("single","/v1/predict",120,1),("batch32","/v1/predict-batch",40,32)]:
                    def payload(i):return sample(i) if batch==1 else {"items":[sample(i*batch+j) for j in range(batch)]}
                    for i in range(10):c.post(path,json=payload(i)).raise_for_status()
                    times=[];errors=0
                    for i in range(count):
                        body=payload(i)
                        start=time.perf_counter()
                        response=c.post(path,json=body)
                        try:
                            response.raise_for_status();d=response.json()
                            assert d["artifact_sha256"]==lock["artifact_sha256"] and len(d["results"])==batch
                            assert all(0<=p["probability"]<=1 for r in d["results"] for p in r["predictions"])
                        except Exception:errors+=1;raise
                        times.append((time.perf_counter()-start)*1000)
                    results[name]={"requests":count,"warmups":10,"contexts_per_request":batch,"errors":errors,
                                   "mean_ms":float(np.mean(times)),"p50_ms":float(np.percentile(times,50)),
                                   "p95_ms":float(np.percentile(times,95)),"p99_ms":float(np.percentile(times,99)),
                                   "max_ms":float(max(times)),"sequential_contexts_per_second":float(count*batch/(sum(times)/1000))}
                    samples.extend({"mode":name,"request_index":i,"latency_ms":t} for i,t in enumerate(times))
                    print(name,results[name],flush=True)
                report={"model_sha256":lock["artifact_sha256"],"measurement":"real Uvicorn loopback HTTP, persistent HTTPX client, serial warm requests, request through parsed/validated response; no DB, Node, external network or concurrent load",
                        "hardware":{"os":platform.platform(),"machine":platform.machine(),"logical_cpu_count":os.cpu_count(),"python":platform.python_version(),
                                    "thread_limit":2},"results":results,"samples":samples,
                        "limitation":"Machine-specific latency; not production throughput or SLA. Batch32 is inference only, not 32 concurrent external payment operations."}
                (REPORTS/"stage7_latency.json").write_text(json.dumps(report,indent=2)+"\n")
        finally:
            server.terminate()
            try:server.wait(timeout=10)
            except subprocess.TimeoutExpired:server.kill();server.wait()
if __name__=="__main__":main()
