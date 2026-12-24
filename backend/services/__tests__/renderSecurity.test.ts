import assert from "node:assert/strict";
import {describe,it} from "node:test";
import express from "express";
import {once} from "node:events";
import {validateRenderRuntime,validateLocalRuntime,origins,rateConfig,localCors,apiGuard} from "../../security/localSecurity";
import {queueConfig} from "../../queue/simulationQueue";
const env={
  SIMULATION_RUNTIME:"render_demo",SIMULATION_CLOUD_CONFIRM:"isolated_synthetic",
  DATABASE_URL:"postgresql://recovery_demo_user:fixture-pass@dpg-example123-a/recovery_demo",
  SIMULATION_REDIS_URL:"redis://default:fixture-pass@red-example123:6379",
  SIMULATION_QUEUE_NAME:"recovery-cloud-demo-v1",ML_SERVICE_URL:"http://127.0.0.1:8001",
  SIMULATION_QUEUE_ENABLED:"true",SIMULATION_SERVE_DASHBOARD:"false",SIMULATION_WORKER_CONCURRENCY:"1",
  CORS_ORIGIN:"https://recovery-demo.vercel.app",ADMIN_API_SECRET:"operator-0123456789abcdef0123456789",
  VIEWER_API_SECRET:"viewer-0123456789abcdef0123456789",
};
describe("Render synthetic demo boundary",()=>{
  it("accepts explicitly isolated authenticated internal resources and one HTTPS origin",()=>{
    assert.doesNotThrow(()=>validateRenderRuntime(env));
    assert.equal(queueConfig(env).queueName,"recovery-cloud-demo-v1");
    assert.deepEqual([...origins(env)],[env.CORS_ORIGIN]);
    assert.equal(rateConfig(env).mutations,30);
    assert.throws(()=>validateLocalRuntime(env));
  });
  it("accepts managed Redis ACL usernames and password-only auth without changing supplied credentials",()=>{
    for(const redisUrl of [
      "redis://managed-generated-user:fixture-pass@red-example123:6379",
      "redis://:fixture-pass@red-example123:6379",
      "redis://default:fixture-pass@red-example123:6379",
    ]){
      const config={...env,SIMULATION_REDIS_URL:redisUrl};
      assert.doesNotThrow(()=>validateRenderRuntime(config));
      assert.equal(queueConfig(config).redisUrl,redisUrl);
    }
  });
  const cases=[
    {SIMULATION_CLOUD_CONFIRM:""},{SIMULATION_RUNTIME:"local"},
    {DATABASE_URL:"postgresql://recovery_demo_user:fixture@127.0.0.1:5432/recovery_demo"},
    {DATABASE_URL:"postgresql://recovery_demo_user:fixture@dpg-example123-a/old_database"},
    {DATABASE_URL:"postgresql://recovery_demo_user:fixture@dpg-example123-a.example.com/recovery_demo"},
    {DATABASE_URL:"postgresql://recovery_demo_user:fixture@dpg-example123-a/recovery_demo?schema=private"},
    {SIMULATION_REDIS_URL:"redis://red-example123:6379"},{SIMULATION_REDIS_URL:"redis://default:fixture@outside.invalid:6379"},
    {SIMULATION_REDIS_URL:"redis://managed-user@red-example123:6379"},{SIMULATION_REDIS_URL:"redis://managed-user:fixture@red-example123:6380"},
    {SIMULATION_REDIS_URL:"redis://managed-user:fixture@red-example123:6379/1"},{SIMULATION_REDIS_URL:"redis://:fixture@outside.invalid:6379"},
    {SIMULATION_QUEUE_NAME:"old-queue"},{ML_SERVICE_URL:"https://other.invalid"},
    {SIMULATION_WORKER_CONCURRENCY:"4"},{SIMULATION_LEGACY_FIXTURE_MODE:"true"},
    {RAZORPAY_KEY_SECRET:"fixture"},{GEMINI_API_KEY:"fixture"},
    {CORS_ORIGIN:"*"},{CORS_ORIGIN:"https://recovery-demo.vercel.app.evil.invalid"},
    {CORS_ORIGIN:"https://recovery-demo.vercel.app/path"},{CORS_ORIGIN:"http://recovery-demo.vercel.app"},{CORS_ORIGIN:"https://recovery-demo.vercel.app:999"},
    {CORS_ORIGIN:"https://a.vercel.app,https://b.vercel.app"},
    {VIEWER_API_SECRET:env.ADMIN_API_SECRET},{SIMULATION_RATE_MUTATIONS:"1000"},
  ];
  it("rejects every unsafe cloud configuration",()=>{for(const change of cases)assert.throws(()=>validateRenderRuntime({...env,...change}),/Invalid (Render|local)/,JSON.stringify(change));});
  it("keeps remote queue disabled in normal local mode",()=>assert.throws(()=>queueConfig({...env,SIMULATION_RUNTIME:"local"})));
  it("permits only the configured Vercel origin and applies operator/viewer authorization over HTTP",async()=>{
    const app=express();app.use(localCors(env));app.use(apiGuard(env));
    app.get("/api/session",(_req,res)=>res.json({role:res.locals.role}));
    app.post("/api/simulation-jobs",(_req,res)=>res.sendStatus(202));
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const base="http://127.0.0.1:"+(server.address() as any).port;
    try{
      const pre=await fetch(base+"/api/simulation-jobs",{method:"OPTIONS",headers:{Origin:env.CORS_ORIGIN,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization,content-type,idempotency-key"}});
      assert.equal(pre.status,204);assert.equal(pre.headers.get("Access-Control-Allow-Origin"),env.CORS_ORIGIN);
      const wrong=await fetch(base+"/api/session",{headers:{Origin:"https://other.vercel.app",Authorization:"Bearer "+env.ADMIN_API_SECRET}});
      assert.equal(wrong.status,403);assert.equal(wrong.headers.get("Access-Control-Allow-Origin"),null);
      const session=await fetch(base+"/api/session",{headers:{Origin:env.CORS_ORIGIN,Authorization:"Bearer "+env.VIEWER_API_SECRET}});
      assert.equal(session.status,200);assert.equal((await session.json() as any).role,"viewer");
      const mutation=await fetch(base+"/api/simulation-jobs",{method:"POST",headers:{Origin:env.CORS_ORIGIN,Authorization:"Bearer "+env.VIEWER_API_SECRET,"Content-Type":"application/json"},body:"{}"});
      assert.equal(mutation.status,403);
    }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
});
