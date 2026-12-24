import {describe,it} from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
import {apiGuard,exactObject,localCors,origins,roleFor,validateLocalRuntime} from "../../security/localSecurity";
const operator="operator-0123456789abcdef0123456789",viewer="viewer-0123456789abcdef0123456789";
const env={ADMIN_API_SECRET:operator,VIEWER_API_SECRET:viewer,DATABASE_URL:"postgresql://local:local@127.0.0.1:5432/recovery_test?schema=public",SIMULATION_REDIS_URL:"redis://127.0.0.1:6379/0",ML_SERVICE_URL:"http://127.0.0.1:8001",SIMULATION_QUEUE_ENABLED:"true"};
describe("Stage 6 local security",()=>{
  it("distinguishes operator and viewer without fallback credentials",()=>{
    assert.equal(roleFor("Bearer "+operator,env),"operator");
    assert.equal(roleFor("Bearer "+viewer,env),"viewer");
    for(const header of [undefined,"Bearer","Bearer "+operator+"x","Bearer demo_secret_123","Basic "+operator,"Bearer "+"x".repeat(257)])assert.equal(roleFor(header,env),null);
    assert.equal(roleFor("Bearer not-configured-operator",{}),null);
  });
  it("validates runnable local configuration and refuses unsafe configuration",()=>{
    assert.doesNotThrow(()=>validateLocalRuntime(env));
    const bad=[{ADMIN_API_SECRET:"123"},{ADMIN_API_SECRET:"replace_with_local_random_value"},{VIEWER_API_SECRET:operator},{DATABASE_URL:"postgresql://local:local@outside.invalid:5432/recovery_test"},{DATABASE_URL:"postgresql://local:local@127.0.0.1:5432/other"},{SIMULATION_REDIS_URL:"redis://outside.invalid:6379/0"},{ML_SERVICE_URL:"http://outside.invalid:8001"},{ML_SERVICE_URL:"http://127.0.0.1:8001/other"},{GEMINI_API_KEY:"example-live-secret"},{RAZORPAY_KEY_ID:"test-credential"},{SIMULATION_LEGACY_FIXTURE_MODE:"true"},{CORS_ORIGIN:"*"},{SIMULATION_RATE_MUTATIONS:"-1"},{PORT:"65536"}];
    for(const change of bad)assert.throws(()=>validateLocalRuntime({...env,...change}),/Invalid local simulation configuration/);
  });
  it("allows only explicitly identified loopback origins",()=>{
    assert.deepEqual([...origins({})],["http://localhost:5173","http://127.0.0.1:5173"]);
    for(const origin of ["https://example.invalid","null","http://127.0.0.1:5173/path","http://localhost.evil.invalid:5173"])assert.throws(()=>origins({CORS_ORIGIN:origin}));
  });
  it("validates exact JSON object shapes",()=>{
    assert.equal(exactObject({transactionId:"a"},["transactionId","eventType"],["transactionId"]),true);
    for(const value of [null,[],{},JSON.parse('{"transactionId":"a","__proto__":{}}'),{transactionId:"a",extra:1}])assert.equal(exactObject(value,["transactionId"]),false);
  });
  it("enforces bounded role-specific rate windows, method and content type",async()=>{
    let now=1000;
    const app=express();app.use(localCors(env));app.use(apiGuard({...env,SIMULATION_RATE_WINDOW_MS:"1000",SIMULATION_RATE_REQUESTS:"20",SIMULATION_RATE_MUTATIONS:"2",SIMULATION_RATE_REJECTED:"2"},()=>now));
    app.get("/test",(_req,res)=>res.json({role:res.locals.role}));app.post("/test",(_req,res)=>res.sendStatus(202));
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    try{
      const url="http://127.0.0.1:"+(server.address() as any).port+"/test";
      const request=(token?:string,method="GET",contentType="application/json",origin?:string)=>fetch(url,{method,headers:{...(token?{Authorization:"Bearer "+token}:{}),"Content-Type":contentType,...(origin?{Origin:origin}:{})}});
      assert.equal((await request()).status,401);assert.equal((await request("wrong")).status,401);
      const rejected=await request("another");assert.equal(rejected.status,429);assert.equal(rejected.headers.get("retry-after"),"1");
      assert.equal((await request(viewer,"POST")).status,403);assert.equal((await request(viewer)).status,200);
      assert.equal((await request(operator,"POST")).status,202);assert.equal((await request(operator,"POST")).status,202);assert.equal((await request(operator,"POST")).status,429);
      assert.equal((await request(operator)).status,200);
      now+=1001;
      assert.equal((await request()).status,401);assert.equal((await request(operator,"POST","text/plain")).status,415);
      assert.equal((await request(operator,"DELETE")).status,405);
      assert.equal((await request(operator,"GET","application/json","http://evil.invalid")).status,403);
    }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
  });
});
