import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DemoSimulator } from '../DemoSimulator';
const id="sim_00000000-0000-4000-8000-000000000001";
const accepted={status:202,ok:true,json:async()=>({jobId:id,transactionId:id,status:"queued",statusUrl:"/api/simulation-jobs/"+id})};
const state=(status:string,extra:object={})=>({status:200,ok:true,json:async()=>({jobId:id,transactionId:id,status,...extra})});
describe("DemoSimulator queue",()=>{
  beforeEach(()=>{cleanup();sessionStorage.clear();sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","fixture");window.fetch=vi.fn();});
  it("submits once, polls server state and refreshes only on real completion",async()=>{
    const refresh=vi.fn(),complete=vi.fn();
    (window.fetch as any).mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce(state("queued")).mockResolvedValueOnce(state("processing"))
      .mockResolvedValueOnce(state("completed",{result:{transactionId:id,auditEntry:{
        transaction_id:id,execution_mode:"simulation",action_taken:"send_nudge",outcome:"pending",predicted_recovery_amount:1000
      }}}));
    render(<DemoSimulator onRefresh={refresh} onComplete={complete} pollIntervalMs={1}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await waitFor(()=>expect(complete).toHaveBeenCalledTimes(1));
    expect(window.fetch).toHaveBeenNthCalledWith(1,expect.stringContaining("/api/simulation-jobs"),
      expect.objectContaining({method:"POST",body:JSON.stringify({failureCode:"checkout_abandoned"})}));
    expect(window.fetch).toHaveBeenCalledTimes(4);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("no payment or message sent");
    expect(sessionStorage.getItem("active_simulation_intent_v2")).toBeNull();
  });
  it("reports worker failure without marking the simulation complete",async()=>{
    const refresh=vi.fn();
    (window.fetch as any).mockResolvedValueOnce(accepted).mockResolvedValueOnce(state("failed"));
    render(<DemoSimulator onRefresh={refresh} pollIntervalMs={1}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await waitFor(()=>expect(screen.getByRole("status")).toHaveTextContent("Simulation job failed"));
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button",{name:/Run recovery simulation/i})).toBeEnabled();
  });
  it("keeps the unconfirmed ID, resumes via GET and never silently resubmits",async()=>{
    (window.fetch as any).mockResolvedValueOnce({status:503,ok:false,json:async()=>({jobId:id,transactionId:id,status:"submission_unconfirmed",error:"Queue acknowledgement unavailable"})})
      .mockResolvedValueOnce(state("completed",{result:{transactionId:id,auditEntry:{transaction_id:id,execution_mode:"simulation",outcome:"escalated",action_taken:"escalate_human"}}}));
    const refresh=vi.fn();
    render(<DemoSimulator onRefresh={refresh} pollIntervalMs={1}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await screen.findByRole("button",{name:/Check job status/i});
    expect(JSON.parse(sessionStorage.getItem("active_simulation_intent_v2")!).jobId).toBe(id);
    fireEvent.click(screen.getByRole("button",{name:/Check job status/i}));
    await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
    expect(window.fetch).toHaveBeenCalledTimes(2);
    expect(window.fetch).toHaveBeenNthCalledWith(2,expect.stringContaining("/api/simulation-jobs/"+id),
      expect.not.objectContaining({method:"POST"}));
  });
  it("poll timeout preserves the job ID and does not invent success",async()=>{
    (window.fetch as any).mockResolvedValueOnce(accepted).mockResolvedValueOnce(state("queued"));
    const refresh=vi.fn();
    render(<DemoSimulator onRefresh={refresh} pollLimit={1} pollIntervalMs={1}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await waitFor(()=>expect(screen.getByRole("status")).toHaveTextContent("timed out"));
    expect(JSON.parse(sessionStorage.getItem("active_simulation_intent_v2")!).jobId).toBe(id);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("restores tracked job after remount without submitting",async()=>{
    sessionStorage.setItem("active_simulation_intent_v2",JSON.stringify({key:"00000000-0000-4000-8000-000000000002",failureCode:"card_declined",jobId:id}));
    render(<DemoSimulator onRefresh={vi.fn()}/>);
    expect(screen.getByRole("button",{name:/Check job status/i})).toBeEnabled();
    expect(window.fetch).not.toHaveBeenCalled();
  });
  it("retries lost POST acknowledgement with the original key and body",async()=>{
    const refresh=vi.fn();
    (window.fetch as any).mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(state("completed",{result:{transactionId:id,auditEntry:{transaction_id:id,execution_mode:"simulation",outcome:"escalated",action_taken:"escalate_human"}}}));
    render(<DemoSimulator onRefresh={refresh} pollIntervalMs={1}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await screen.findByRole("button",{name:/Retry same submission/i});
    const saved=JSON.parse(sessionStorage.getItem("active_simulation_intent_v2")!);
    fireEvent.click(screen.getByRole("button",{name:/Retry same submission/i}));
    await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
    const calls=(window.fetch as any).mock.calls;
    expect(calls[0][1].headers["Idempotency-Key"]).toBe(saved.key);
    expect(calls[1][1].headers["Idempotency-Key"]).toBe(saved.key);
    expect(calls[1][1].body).toBe(calls[0][1].body);
  });
  it("polls retry_wait without submitting another request",async()=>{
    const refresh=vi.fn();
    (window.fetch as any).mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce(state("retry_wait",{attemptCount:1,maxAttempts:4,nextAttemptAt:new Date().toISOString()}))
      .mockResolvedValueOnce(state("completed",{result:{transactionId:id,auditEntry:{transaction_id:id,execution_mode:"simulation",outcome:"escalated",action_taken:"escalate_human"}}}));
    render(<DemoSimulator onRefresh={refresh} pollIntervalMs={50}/>);
    fireEvent.click(screen.getByRole("button",{name:/Run recovery simulation/i}));
    await waitFor(()=>expect(screen.getByRole("status")).toHaveTextContent("Retry scheduled"));
    await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
    expect((window.fetch as any).mock.calls.filter((c:any)=>c[1]?.method==="POST")).toHaveLength(1);
  });
  it("handles a durable failed replay without pretending it completed",async()=>{
    const refresh=vi.fn();
    sessionStorage.setItem("active_simulation_intent_v2",JSON.stringify({key:"00000000-0000-4000-8000-000000000002",failureCode:"card_declined",jobId:id}));
    (window.fetch as any).mockResolvedValueOnce(state("failed",{attemptCount:4,maxAttempts:4,errorCode:"ml_unavailable"}));
    render(<DemoSimulator onRefresh={refresh}/>);
    fireEvent.click(screen.getByRole("button",{name:/Retry same submission/i}));
    await waitFor(()=>expect(screen.getByRole("status")).toHaveTextContent("Simulation job failed"));
    expect(refresh).not.toHaveBeenCalled();
    expect(window.fetch).toHaveBeenCalledTimes(1);
  });
  it("shows durable terminal failed jobs without requeueing them",async()=>{
    (window.fetch as any).mockResolvedValueOnce({ok:true,status:200,json:async()=>({jobs:[{transactionId:id,attemptCount:4,maxAttempts:4,lastError:"ml_unavailable",updatedAt:new Date().toISOString()}]})});
    render(<DemoSimulator onRefresh={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:/View failed jobs/i}));
    await screen.findByText("ML service unavailable");
    expect(screen.getByText("4/4")).toBeInTheDocument();
    expect(window.fetch).toHaveBeenCalledTimes(1);
    expect((window.fetch as any).mock.calls[0][0]).toContain("/api/simulation-jobs/failed");
  });
});
