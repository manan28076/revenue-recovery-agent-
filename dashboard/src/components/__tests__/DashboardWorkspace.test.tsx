import {afterEach,describe,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen} from "@testing-library/react";
import "@testing-library/jest-dom";
import App from "../../App";
import {AuditLogTable} from "../AuditLogTable";
import type {AuditLogRow} from "../../types";
const report={scope:"synthetic_simulation",total_events:12,total_amount_at_risk:123400,total_expected_net_value:45600,total_simulated_recovery:30000,total_verified_revenue_recovered:0,intervention_budget_used:100,intervention_budget_limit:1000,outcome_breakdown:{recovered:3,pending:9},root_cause_breakdown:{card_decline:12},action_breakdown:{retry_payment:12},action_recovered_breakdown:{retry_payment:30000}};
const rows:AuditLogRow[]=Array.from({length:12},(_,i)=>({transactionId:"txn_"+i,rootCause:i===11?"insufficient_funds":"card_decline",diagnosisConfidence:.9,recoveryProbability:.5,probabilitySource:"ml_synthetic",classifierReasoning:"test",actionTaken:"retry_payment",strategyReasoning:"test",outcome:i===11?"failed":"pending",amountRecovered:0,predictedRecoveryAmount:1000,recoverySource:null,expectedRecoveryValue:500,interventionCost:0,expectedNetValue:500,recoveryLinkUrl:null,aiSource:null,executionMode:"simulation",paymentEvent:{transactionId:"txn_"+i,amount:1000,currency:"INR",status:"failed",failureCode:"card_declined",isRealRazorpayObject:false}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();sessionStorage.clear();});
describe("redesigned recovery workspace",()=>{
 it("links reviewers to the public walkthrough before sign-in",()=>{
   render(<App/>);
   expect(screen.getByRole("link",{name:/View recorded walkthrough/})).toHaveAttribute("href","/demo.html");
 });
 it("paginates, searches human-readable causes, and filters actual rows",()=>{
   render(<AuditLogTable rows={rows}/>);
   expect(screen.getAllByRole("button",{name:"Expand decision details"})).toHaveLength(10);
   fireEvent.click(screen.getByRole("button",{name:"Next"}));
   expect(screen.getByText("txn_11")).toBeInTheDocument();
   expect(screen.getAllByRole("button",{name:"Expand decision details"})).toHaveLength(2);
   fireEvent.change(screen.getByRole("searchbox",{name:"Search decisions"}),{target:{value:"Insufficient funds"}});
   expect(screen.getAllByRole("button",{name:"Expand decision details"})).toHaveLength(1);
   expect(screen.getByText("txn_11")).toBeInTheDocument();
   fireEvent.change(screen.getByLabelText("Outcome"),{target:{value:"pending"}});
   expect(screen.getByText("No decisions match these filters.")).toBeInTheDocument();
   fireEvent.click(screen.getByRole("button",{name:"Clear filters"}));
   expect(screen.getAllByRole("button",{name:"Expand decision details"})).toHaveLength(10);
 });
 it("shows real fetched values, separates review/evidence, and preserves stale data on refresh failure",async()=>{
   let fail=false;
   vi.stubGlobal("fetch",vi.fn(async(path:string)=>{
     if(fail)return new Response("",{status:503});
     return Response.json(path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:rows);
   }));
   render(<App/>);
   fireEvent.change(screen.getByLabelText("Local access token"),{target:{value:"viewer-test"}});
   fireEvent.click(screen.getByRole("button",{name:"Connect"}));
   await screen.findByText("Viewer · read-only");
   expect(screen.getByText("₹1,234")).toBeInTheDocument();
   expect(screen.getByText("₹0")).toBeInTheDocument();
   expect(screen.queryByRole("button",{name:"Run recovery simulation"})).not.toBeInTheDocument();
   fireEvent.click(screen.getByRole("button",{name:"Human Review"}));
   expect(screen.getByText("txn_11")).toBeInTheDocument();
   expect(screen.getAllByRole("button",{name:"Expand decision details"})).toHaveLength(1);
   fireEvent.click(screen.getByRole("button",{name:"Overview"}));
   fail=true;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
   await screen.findByText("Stale data");
   expect(screen.getByText("₹1,234")).toBeInTheDocument();
   expect(screen.getByRole("alert")).toHaveTextContent("Showing last successful snapshot");
 });
 it("disables overlapping manual refreshes and aborts an in-flight refresh on disconnect",async()=>{
   let resolvePending:(()=>void)|undefined;
   let hold=false,calls=0;const signals:AbortSignal[]=[];
   vi.stubGlobal("fetch",vi.fn((path:string,init:RequestInit)=>{
     calls++;
     const value=path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:rows;
     if(!hold)return Promise.resolve(Response.json(value));
     signals.push(init.signal!);
     return new Promise<Response>(resolve=>{const prior=resolvePending;resolvePending=()=>{prior?.();resolve(Response.json(value));};});
   }));
   render(<App/>);
   fireEvent.change(screen.getByLabelText("Local access token"),{target:{value:"viewer-test"}});
   fireEvent.click(screen.getByRole("button",{name:"Connect"}));
   await screen.findByText("Viewer · read-only");
   // A manual refresh stays in flight; the refresh button cannot trigger another batch.
   hold=true;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
   expect(calls).toBe(6);
   expect(screen.getByRole("button",{name:"Refreshing…"})).toBeDisabled();
   fireEvent.click(screen.getByRole("button",{name:"Refreshing…"}));
   expect(calls).toBe(6);
   // Disconnect cancels the signal and late completions must not repopulate the session.
   fireEvent.click(screen.getByRole("button",{name:"Disconnect"}));
   expect(signals.every(s=>s.aborted)).toBe(true);
   await act(async()=>resolvePending?.());
   expect(screen.queryByText("Viewer · read-only")).not.toBeInTheDocument();
   expect(screen.getByLabelText("Local access token")).toBeInTheDocument();
   expect(calls).toBe(6);
 });
 it("coalesces interval refreshes while the network is slow and updates afterward",async()=>{
   vi.useFakeTimers();
   sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
   let calls=0,hold=false,release:(()=>void)|undefined;
   vi.stubGlobal("fetch",vi.fn((path:string)=>{
     calls++;
     const value=path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:rows;
     if(!hold)return Promise.resolve(Response.json(value));
     return new Promise<Response>(resolve=>{const previous=release;release=()=>{previous?.();resolve(Response.json(value));};});
   }));
   await act(async()=>{render(<App/>);});
   expect(screen.getByText("Viewer · read-only")).toBeInTheDocument();
   expect(calls).toBe(3);
   hold=true;
   await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
   expect(calls).toBe(6);
   await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
   expect(calls).toBe(6);
   hold=false;
   await act(async()=>release?.());
   expect(calls).toBe(9);
   expect(screen.getByRole("button",{name:"Refresh"})).toBeEnabled();
 });
 it("clears the prior session and data when a refresh is rejected",async()=>{
   let reject=false;
   vi.stubGlobal("fetch",vi.fn(async(path:string)=>reject?new Response("",{status:403}):Response.json(path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:rows)));
   sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
   render(<App/>);await screen.findByText("Viewer · read-only");
   reject=true;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
   await screen.findByText("Access token rejected.");
   expect(screen.queryByText("₹1,234")).not.toBeInTheDocument();
   expect(sessionStorage.getItem("SIMULATION_ACCESS_TOKEN")).toBeNull();
   expect(screen.queryByText("Viewer · read-only")).not.toBeInTheDocument();
 });
});

describe("redesign navigation and visual data",()=>{
  it("drills into the exact recent decision and retains viewer restrictions",async()=>{
    vi.stubGlobal("fetch",vi.fn(async(path:string)=>Response.json(
      path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:path.startsWith("/api/override-history/")?[]:rows
    )));
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
    render(<App/>);
    await screen.findByText("Viewer · read-only");
    fireEvent.click(screen.getByRole("button",{name:/^txn_1$/}));
    expect(screen.getByRole("searchbox",{name:"Search decisions"})).toHaveValue("txn_1");
    expect(screen.getAllByRole("button",{name:"Collapse decision details"})).toHaveLength(1);
    expect(screen.queryByText("txn_10",{exact:true})).not.toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Simulate paid outcome"})).toBeDisabled();
  });
  it("filters audit records from the actual outcome chart",async()=>{
    vi.stubGlobal("fetch",vi.fn(async(path:string)=>Response.json(path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:rows)));
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
    render(<App/>);
    await screen.findByText("Viewer · read-only");
    fireEvent.click(screen.getByTitle("Inspect Pending confirmation decisions"));
    expect(screen.getByLabelText("Outcome")).toHaveValue("pending");
    expect(screen.queryByText("txn_11",{exact:true})).not.toBeInTheDocument();
  });
  it("keeps the operator simulator available once and presents audit navigation without repeated controls",async()=>{
    vi.stubGlobal("fetch",vi.fn(async(path:string)=>Response.json(path==="/api/session"?{role:"operator"}:path==="/api/report"?report:rows)));
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","operator-test");
    render(<App/>);
    await screen.findByText("Operator access");
    expect(screen.getAllByRole("button",{name:"Run recovery simulation"})).toHaveLength(1);
    fireEvent.click(screen.getByRole("button",{name:"Audit trail"}));
    expect(screen.queryByRole("button",{name:"Run recovery simulation"})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Open simulator"}));
    expect(screen.getByRole("button",{name:"Run recovery simulation"})).toBeEnabled();
  });
});
