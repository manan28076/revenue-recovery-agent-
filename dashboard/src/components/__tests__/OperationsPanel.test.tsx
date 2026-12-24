import {describe,it,expect,vi,beforeEach,afterEach} from "vitest";
import {render,screen,fireEvent,waitFor,cleanup} from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import {OperationsPanel} from "../OperationsPanel";
const base={observedAt:"2026-12-24T01:00:00Z",windowMinutes:15,overall:"healthy",
  services:{api:{status:"ready"},postgres:{status:"ready",latencyMs:12},redis:{status:"ready",latencyMs:2},ml:{status:"ready",latencyMs:20}},
  queueEnabled:true,brokerCounts:{waiting:0,active:0,delayed:0,failed:0},modelVersion:"recovery-probability-v1.0.0",apiTelemetry:{pending:0,dropped:0,inFlight:false},
  durable:{workflowCounts:{queued:0,processing:0,retry_wait:0,completed:20,failed:0},due:{count:0,oldestDueMs:null},
    attemptCounts:[{state:"succeeded",errorCode:null,count:20}],latencies:[{kind:"ml",label:"predict",samples:16,successes:16,failures:0,meanMs:40,p50Ms:30,p95Ms:80,maxMs:100}],
    workflowLatency:{},breakerEvents:{},circuit:{state:"closed",failures:0,openUntil:null},workers:[{workerId:"abcd1234-1111-4111-8111-111111111111",liveness:"active",concurrency:4,lastSeenAt:"2026-12-24T01:00:00Z",lastScanAt:null,lastScanStatus:"ok",scanFailures:0,scanCount:5,publishRequests:20,telemetryDropped:0}],activeWorkers:1,workerListLimit:50,heartbeatStaleMs:10000}};
const response=(body:unknown)=>({ok:true,status:200,json:async()=>body});
describe("OperationsPanel",()=>{
  beforeEach(()=>{window.fetch=vi.fn();});afterEach(()=>cleanup());
  it("displays measured latency, workflow state and heartbeat; requests authenticated snapshot",async()=>{
    (window.fetch as any).mockResolvedValue(response(base));
    render(<OperationsPanel adminSecret="fixture-secret"/>);
    await screen.findByText("healthy");
    expect(screen.getByText("abcd1234")).toBeInTheDocument();expect(screen.getAllByText("80.0 ms").length).toBeGreaterThan(0);
    expect(window.fetch).toHaveBeenCalledWith(expect.stringContaining("/api/operations?minutes=15"),expect.objectContaining({headers:{Authorization:"Bearer fixture-secret"}}));
  });
  it("shows unavailable data as unknown, not zero or healthy",async()=>{
    (window.fetch as any).mockResolvedValue(response({...base,overall:"degraded",services:{...base.services,postgres:{status:"unavailable",latencyMs:2},redis:{status:"unavailable",latencyMs:1000}},durable:null,brokerCounts:null}));
    render(<OperationsPanel adminSecret="fixture"/>);
    await screen.findByText("degraded");
    expect(screen.getByText(/Database snapshot unavailable/)).toBeInTheDocument();expect(screen.getByText(/Broker not reachable/)).toBeInTheDocument();
    expect(screen.queryByText("abcd1234")).toBeNull();
  });
  it("switches activity window and shows authentication errors",async()=>{
    (window.fetch as any).mockResolvedValueOnce(response(base)).mockResolvedValueOnce({ok:false,status:401,json:async()=>({})});
    render(<OperationsPanel adminSecret="fixture"/>);await screen.findByText("healthy");
    fireEvent.change(screen.getByLabelText("Activity window"),{target:{value:"60"}});
    await waitFor(()=>expect(screen.getByRole("alert")).toHaveTextContent("Enter the access token"));
    expect(window.fetch).toHaveBeenLastCalledWith(expect.stringContaining("minutes=60"),expect.anything());
  });
});
