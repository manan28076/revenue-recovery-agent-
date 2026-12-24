/** Co-located HTTP API + durable worker. Local ML stays a loopback-only process. */
import "dotenv/config";
import {once} from "node:events";
import {app} from "./server";
import {prisma} from "./db/prismaClient";
import {stopTelemetry} from "./observability/telemetry";
import {closeSimulationQueue} from "./queue/simulationQueue";
import {bounded,createReliableWorker} from "./queue/reliableSimulationQueue";
import {reliabilityConfig} from "./queue/reliabilityConfig";
import {isRenderDemo,validateLocalRuntime,validateRenderRuntime} from "./security/localSecurity";

async function main(){
  const cloud=isRenderDemo();
  if(cloud)validateRenderRuntime();else validateLocalRuntime();
  const cfg=reliabilityConfig();
  const port=Number(process.env.PORT??(cloud?10000:4000)),host=cloud?"0.0.0.0":"127.0.0.1";
  // Fail closed on schema/DB problems before opening an HTTP port.
  const real=await prisma.paymentEvent.count({where:{isRealRazorpayObject:true}});
  if(real!==0)throw new Error("Synthetic demo database contains non-synthetic objects");
  const handle=createReliableWorker(cfg);
  let server:ReturnType<typeof app.listen>|undefined;
  let stopping=false;
  async function stop(){
    if(stopping)return;stopping=true;app.locals.combinedReady=false;
    const deadline=setTimeout(()=>process.exit(1),25000);deadline.unref();
    try{
      if(server){server.closeIdleConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
      await handle.close();await closeSimulationQueue();await stopTelemetry();await prisma.$disconnect();
    }catch{process.exitCode=1;}
    finally{clearTimeout(deadline);}
  }
  process.once("SIGINT",()=>void stop());
  process.once("SIGTERM",()=>void stop());
  try{
    await bounded(handle.worker.waitUntilReady(),20000);
    if(stopping)return;
    server=app.listen(port,host);
    server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxHeadersCount=64;
    await once(server,"listening");
    app.locals.combinedReady=true;
    console.log(JSON.stringify({event:"combined_simulation_ready",port,mode:cloud?"render_demo":"local",workerId:handle.workerId}));
  }catch{
    process.exitCode=1;
    await stop();
  }
}
void main().catch(async()=>{console.error("Combined synthetic runtime startup failed");await prisma.$disconnect().catch(()=>{});process.exitCode=1;});
