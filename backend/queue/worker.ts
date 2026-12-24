import "dotenv/config";
import { prisma } from "../db/prismaClient";
import { createSimulationWorker, queueConfig } from "./simulationQueue";
async function main(){
  if(process.env.SIMULATION_QUEUE_ENABLED!=="true")throw new Error("Enable the local synthetic simulation queue first.");
  const concurrency=Number(process.env.SIMULATION_WORKER_CONCURRENCY??1);
  const {worker,close}=createSimulationWorker(queueConfig(),undefined,concurrency);
  worker.on("completed",job=>console.log("Synthetic job completed:",job.id));
  worker.on("failed",job=>console.warn("Synthetic job failed:",job?.id??"unknown"));
  let closing=false;
  const shutdown=async()=>{
    if(closing)return;
    closing=true;
    try{await close();await prisma.$disconnect();}
    catch{console.error("Worker shutdown unsuccessful");process.exitCode=1;}
  };
  process.once("SIGINT",()=>void shutdown());
  process.once("SIGTERM",()=>void shutdown());
  await worker.waitUntilReady();
  if(!closing)console.log(`Local synthetic simulation worker ready (concurrency ${concurrency}).`);
}
main().catch(err=>{console.error("Simulation worker startup failed:",err instanceof Error?err.message:"unknown");process.exitCode=1;});
