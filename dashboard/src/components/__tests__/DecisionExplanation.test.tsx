import {afterEach,expect,it,vi} from "vitest";
import {cleanup,render,fireEvent,screen} from "@testing-library/react";
import "@testing-library/jest-dom";
import {DecisionExplanation} from "../DecisionExplanation";
import type {AuditLogRow} from "../../types";
const row={transactionId:"sim_example",modelVersion:"recovery-probability-v1.0.0",actionTaken:"retry_payment",explanationAvailable:true} as AuditLogRow;
const explanation=(action:string,p:number)=>({action,base_raw_margin:-.2,raw_margin:0,raw_probability:.5,calibrated_probability:p,contributions:[{feature:"amount_paise",value:.3},{feature:"attempt_count",value:-.1}]});
const body={method:"xgboost_tree_shap_grouped_raw_margin_v1",units:"uncalibrated_log_odds",model_version:row.modelVersion,explanations:[explanation("retry_payment",.51),explanation("send_nudge",.65)]};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it("loads on demand and shows the actual calibrated score and signed features for each action",async()=>{
 const fetch=vi.fn(async(_path:string)=>Response.json(body));vi.stubGlobal("fetch",fetch);
 render(<DecisionExplanation row={row}/>);
 expect(fetch).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"Explain prediction"}));
 await screen.findByText("51.00%");
 expect(screen.getByText("+0.3000")).toBeInTheDocument();expect(screen.getByText("-0.1000")).toBeInTheDocument();
 fireEvent.change(screen.getByLabelText("Candidate action"),{target:{value:"send_nudge"}});
 expect(screen.getByText("65.00%")).toBeInTheDocument();
 expect(fetch).toHaveBeenCalledTimes(1);
 expect(fetch.mock.calls[0][0]).toBe("/api/model-explanation/sim_example");
});
it("does not invent SHAP for older records",()=>{
 const fetch=vi.fn();vi.stubGlobal("fetch",fetch);render(<DecisionExplanation row={{...row,explanationAvailable:false}}/>);
 expect(screen.getByText(/No saved prediction context/)).toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Explain prediction"})).not.toBeInTheDocument();expect(fetch).not.toHaveBeenCalled();
});
it("reports service errors without showing fabricated charts",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>new Response("",{status:503})));
 render(<DecisionExplanation row={row}/>);fireEvent.click(screen.getByRole("button",{name:"Explain prediction"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("Explanation temporarily unavailable");
 expect(screen.queryByLabelText("Signed feature contributions")).not.toBeInTheDocument();
});
