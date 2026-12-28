"""Launch real loopback FastAPI and call the Node/Express smoke script; no DB or external services."""
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def main():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    url=f"http://127.0.0.1:{port}"
    with (ROOT/"reports/stage7_uvicorn.log").open("w") as log:
        server=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port",str(port)],
                                cwd=ROOT,stdout=log,stderr=log,env={**os.environ,"OMP_NUM_THREADS":"2","OPENBLAS_NUM_THREADS":"2"})
        try:
            for _ in range(100):
                if server.poll() is not None:raise RuntimeError("Uvicorn stopped")
                try:
                    with urllib.request.urlopen(url+"/health",timeout=.3) as r:
                        if r.status==200:break
                except OSError:time.sleep(.15)
            else:raise RuntimeError("Uvicorn did not become ready")
            print("FastAPI ready on local loopback.",flush=True)
            subprocess.run(["node","--import","tsx","backend/scripts/verifyLegacyIntegrationSmoke.ts"],cwd=ROOT.parent,
                           env={**os.environ,"ML_SERVICE_URL":url,"ML_TIMEOUT_MS":"2500","GEMINI_API_KEY":"fixture-only"},
                           check=True,timeout=40)
        finally:
            server.terminate()
            try:server.wait(timeout=10)
            except subprocess.TimeoutExpired:server.kill();server.wait()
if __name__=="__main__":main()
