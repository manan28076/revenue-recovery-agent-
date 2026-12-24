import {randomUUID} from "node:crypto";
import {prisma} from "../db/prismaClient";
import {telemetryStats} from "./telemetry";
export const HEARTBEAT_INTERVAL_MS=2000;
export const HEARTBEAT_STALE_MS=10000;
export type ScanStatus="ok"|"database_error"|"broker_error";
export function workerLiveness(lastSeenAt:Date,stoppedAt:Date|null,now:Date){
  return stoppedAt?"stopped":now.getTime()-lastSeenAt.getTime()>HEARTBEAT_STALE_MS?"stale":"active";
}
export function createWorkerHeartbeat(concurrency:number){
  const workerId=randomUUID();
  let lastScanAt:Date|null=null,lastScanStatus:ScanStatus|null=null,scanCount=0,scanFailures=0,publishRequests=0;
  let inFlight:Promise<void>|undefined,timer:ReturnType<typeof setInterval>|undefined;
  let lastPrune=0;
  function recordScan(status:ScanStatus,published:number){
    lastScanAt=new Date();lastScanStatus=status;scanCount++;
    if(status!=="ok")scanFailures++;
    publishRequests+=published;
  }
  async function update(stopped=false){
    if(inFlight)await inFlight;
    // Only telemetry writes; never gate job processing on heartbeat availability.
    inFlight=(async()=>{
      try{
        const dropped=telemetryStats().dropped;
        await prisma.$executeRaw`INSERT INTO simulation_worker_heartbeats(worker_id,started_at,last_seen_at,stopped_at,concurrency,last_scan_at,last_scan_status,scan_count,scan_failures,publish_requests,telemetry_dropped)
          VALUES(${workerId},clock_timestamp() AT TIME ZONE 'UTC',clock_timestamp() AT TIME ZONE 'UTC',CASE WHEN ${stopped} THEN clock_timestamp() AT TIME ZONE 'UTC' ELSE NULL END,${concurrency},${lastScanAt},${lastScanStatus},${scanCount},${scanFailures},${publishRequests},${dropped})
          ON CONFLICT(worker_id) DO UPDATE SET last_seen_at=excluded.last_seen_at,stopped_at=excluded.stopped_at,last_scan_at=excluded.last_scan_at,last_scan_status=excluded.last_scan_status,scan_count=excluded.scan_count,scan_failures=excluded.scan_failures,publish_requests=excluded.publish_requests,telemetry_dropped=excluded.telemetry_dropped`;
        if(Date.now()-lastPrune>60000){lastPrune=Date.now();await prisma.$executeRaw`DELETE FROM simulation_worker_heartbeats WHERE worker_id IN (SELECT worker_id FROM simulation_worker_heartbeats WHERE last_seen_at < (clock_timestamp() AT TIME ZONE 'UTC') - interval '7 days' LIMIT 1000)`.catch(()=>{});}
      }catch{console.log(JSON.stringify({level:"warn",event:"simulation_heartbeat_unavailable",workerId}));}
    })().finally(()=>{inFlight=undefined;});
    await inFlight;
  }
  void update();
  timer=setInterval(()=>{if(!inFlight)void update();},HEARTBEAT_INTERVAL_MS);timer.unref();
  return {workerId,recordScan,close:async()=>{if(timer)clearInterval(timer);await update(true);}};
}
