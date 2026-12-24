import "dotenv/config";
import {validateLocalRuntime} from "../security/localSecurity";
import {stopTelemetry} from "../observability/telemetry";
import {prisma} from "../db/prismaClient";
import {reliabilityConfig} from "./reliabilityConfig";
import {createReliableWorker} from "./reliableSimulationQueue";
async function main(){
  validateLocalRuntime(process.env,false);
  if(process.env.SIMULATION_QUEUE_ENABLED!=="true")throw new Error("Simulation queue not enabled");
  const cfg=reliabilityConfig(),handle=createReliableWorker(cfg);
  let stopping=false;
  const stop=async()=>{if(stopping)return;stopping=true;try{await handle.close();await stopTelemetry();await prisma.$disconnect();}catch{process.exitCode=1;}};
  process.once("SIGTERM",()=>void stop());process.once("SIGINT",()=>void stop());
  await handle.worker.waitUntilReady();
  if(!stopping)console.log(JSON.stringify({event:"simulation_worker_ready",message:"Reliable synthetic worker ready",workerId:handle.workerId,concurrency:cfg.concurrency}));
}
main().catch(()=>{console.error("Reliable worker startup failed");process.exitCode=1;});
