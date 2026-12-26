import {afterEach,describe,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen} from "@testing-library/react";
import "@testing-library/jest-dom";
vi.mock("../../api",async importOriginal=>{
  const api=await importOriginal<typeof import("../../api")>();
  return {...api,API_BASE:"https://example.onrender.com"};
});
import App from "../../App";

const report={scope:"synthetic_simulation",total_events:0,total_amount_at_risk:0,total_expected_net_value:0,total_simulated_recovery:0,total_verified_revenue_recovered:0,intervention_budget_used:0,intervention_budget_limit:0,outcome_breakdown:{},root_cause_breakdown:{},action_breakdown:{},action_recovered_breakdown:{}};
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();sessionStorage.clear();});
describe("hosted demo connection",()=>{
  it("shows a wake-up state, then reconnects automatically",async()=>{
    vi.useFakeTimers();
    let ready=false;
    const fetch=vi.fn(async(path:string)=>ready?Response.json(path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:[]):new Response("",{status:503}));
    vi.stubGlobal("fetch",fetch);
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
    await act(async()=>{render(<App/>);});
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for the demo server");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    ready=true;
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(screen.getByText("Viewer · read-only")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(6);
  });
  it("stops automatic cold-start retry after the budget and allows a manual retry",async()=>{
    vi.useFakeTimers();
    let ready=false;
    const fetch=vi.fn(async(path:string)=>ready?Response.json(path==="/api/session"?{role:"viewer"}:path==="/api/report"?report:[]):new Response("",{status:503}));
    vi.stubGlobal("fetch",fetch);
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","viewer-test");
    await act(async()=>{render(<App/>);});
    await act(async()=>{await vi.advanceTimersByTimeAsync(95000);});
    expect(screen.getByRole("alert")).toHaveTextContent("Simulation API unavailable");
    const count=fetch.mock.calls.length;
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
    expect(fetch).toHaveBeenCalledTimes(count);
    ready=true;
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Retry connection"}));});
    expect(screen.getByText("Viewer · read-only")).toBeInTheDocument();
  });
  it("does not mislabel rejected credentials as a cold start",async()=>{
    vi.useFakeTimers();
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("",{status:401})));
    sessionStorage.setItem("SIMULATION_ACCESS_TOKEN","wrong-test");
    await act(async()=>{render(<App/>);});
    expect(screen.getByRole("alert")).toHaveTextContent("Access token rejected.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(sessionStorage.getItem("SIMULATION_ACCESS_TOKEN")).toBeNull();
  });
});
