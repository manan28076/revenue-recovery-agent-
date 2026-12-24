import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {safeEvent,routeLabel} from "../../observability/telemetry";
import {workerLiveness,HEARTBEAT_STALE_MS} from "../../observability/workerHeartbeat";
import {deadline} from "../../observability/operations";
test("normalizes routes: no untrusted path, query or high cardinality identifier",()=>{
  assert.equal(routeLabel("GET","/api/simulation-jobs/sim_"+randomUUID()),"GET /api/simulation-jobs/:id");
  assert.equal(routeLabel("POST","/api/simulation-jobs"),"POST /api/simulation-jobs");
  assert.equal(routeLabel("GET","/api/secret-value"),"other");
  assert.equal(routeLabel("GET","/api/report?token=secret"),"other");
});
test("telemetry strips extra credential/payload properties and unsafe identifiers",()=>{
  const requestId=randomUUID(),workflowId="sim_"+randomUUID();
  const event=safeEvent({kind:"http",label:"POST /api/simulation-jobs",outcome:"success",statusCode:202,durationMs:1.235,requestId,workflowId,body:{secret:"private"},authorization:"Bearer secret"} as any);
  assert.ok(event);assert.equal(event.requestId,requestId);assert.equal(event.workflowId,workflowId);assert.equal(event.durationMs,1.24);
  assert.ok(!JSON.stringify(event).includes("secret"));
  const unsafe=safeEvent({kind:"http",label:"other",outcome:"client_error",requestId:"raw-token",workflowId:"real-payment"});
  assert.equal(unsafe?.requestId,undefined);assert.equal(unsafe?.workflowId,undefined);
  assert.equal(safeEvent({kind:"http",label:"secret-url",outcome:"success"}),null);
  assert.equal(safeEvent({kind:"ml",label:"predict",outcome:"success",durationMs:NaN}),null);
  assert.equal(safeEvent({kind:"ml",label:"predict",outcome:"invented"}),null);
});
test("heartbeat distinguishes active, stale and stopped",()=>{
  const now=new Date("2026-12-24T00:00:00Z");
  assert.equal(workerLiveness(new Date(now.getTime()-1000),null,now),"active");
  assert.equal(workerLiveness(new Date(now.getTime()-HEARTBEAT_STALE_MS-1),null,now),"stale");
  assert.equal(workerLiveness(now,now,now),"stopped");
});
test("health deadline resolves completed operations and bounds stalled probes",async()=>{
  assert.equal(await deadline(Promise.resolve("PONG"),50),"PONG");
  await assert.rejects(deadline(new Promise(()=>{}),20),/Health deadline/);
});
