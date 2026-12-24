/** Live Redis smoke test; creates and removes only a uniquely named queue. */
import "dotenv/config";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Queue, Worker} from "bullmq";
import IORedis from "ioredis";
import {parseWakeup, WAKEUP_NAME, wakeupId, type Wakeup} from "../queue/reliableSimulationQueue";

async function main() {
  const url = new URL(process.env.SIMULATION_REDIS_URL ?? "");
  if (url.protocol !== "redis:" || !["127.0.0.1", "localhost"].includes(url.hostname)
      || !url.port || url.username || url.password || url.search || url.hash || !/^\/[0-9]+$/.test(url.pathname)) {
    throw new Error("The queue smoke test requires a disposable local Redis URL.");
  }
  const queueName = "rr_bullmq_upgrade_check_" + randomUUID();
  const producer = new IORedis(url.toString(), {maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 1500});
  const consumer = new IORedis(url.toString(), {maxRetriesPerRequest: null, connectTimeout: 1500});
  producer.on("error", () => {}); consumer.on("error", () => {});
  const queue = new Queue<Wakeup>(queueName, {connection: producer, defaultJobOptions: {attempts: 1}});
  queue.on("error", () => {});
  const worker = new Worker<Wakeup>(queueName, async job => parseWakeup(job.data, job.id, job.name),
    {connection: consumer, concurrency: 1, autorun: false, maxStalledCount: 1});
  worker.on("error", () => {});
  let run: Promise<void> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let ready = false;
  try {
    await Promise.race([
      Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]),
      new Promise<never>((_, reject) => {timeout = setTimeout(() => reject(new Error("Redis readiness timeout")), 8000);})
    ]);
    clearTimeout(timeout); ready = true;
    console.log("PASS live Redis producer and consumer readiness");
    const job = (attempt: number) => {
      const transactionId = "sim_" + randomUUID();
      return {name: WAKEUP_NAME, data: {transactionId, attempt, version: 3 as const},
        opts: {jobId: wakeupId(transactionId, attempt)}};
    };
    const jobs = [job(1), job(2)];
    await queue.addBulk(jobs);
    await queue.addBulk([jobs[0]]);
    const counts = await queue.getJobCounts("waiting");
    assert.equal(counts.waiting, 2);
    console.log("PASS bulk enqueue and stable wakeup-ID deduplication");
    const bad = job(1);
    await queue.add(WAKEUP_NAME, {...bad.data, version: 2 as unknown as 3}, bad.opts);
    const processed = new Set<string>();
    const failures = new Set<string>();
    const done = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Worker did not reach terminal states")), 12000);
      const check = () => {if (processed.size === 2 && failures.size === 1) {clearTimeout(timeout); resolve();}};
      worker.on("completed", j => {if (j.id) processed.add(j.id); check();});
      worker.on("failed", j => {if (j?.id) failures.add(j.id); check();});
    });
    run = worker.run(); run.catch(() => {});
    await done;
    assert.deepEqual(processed, new Set(jobs.map(j => j.opts.jobId)));
    assert.deepEqual(failures, new Set([bad.opts.jobId]));
    for (const j of jobs) {
      const loaded = await queue.getJob(j.opts.jobId);
      assert.equal(await loaded?.getState(), "completed");
      assert.deepEqual(loaded?.returnvalue, j.data);
    }
    assert.equal(await (await queue.getJob(bad.opts.jobId))?.getState(), "failed");
    console.log("PASS worker processed both valid wakeups and rejected invalid input");
    const end = await queue.getJobCounts("completed", "failed");
    assert.equal(end.completed, 2); assert.equal(end.failed, 1);
    console.log("PASS broker terminal-state counts and retained result roundtrip");
  } finally {
    clearTimeout(timeout);
    try {await worker.close(true); await run;} finally {
      try {if (ready) await queue.obliterate({force: false});}
      finally {await queue.close(); producer.disconnect(); consumer.disconnect();}
    }
  }
}
main().catch(err => { console.error("Queue smoke test failed:", err instanceof Error ? err.message : "unknown error"); process.exitCode = 1; });
