// This endpoint exposes only synthetic records. Legacy source labels never imply actual money.
type Entry={outcome:string;amountRecovered:number;recoverySource:string|null;actionTaken:string;
  paymentEvent:{amount:number;isRealRazorpayObject:boolean};executionMode:string|null};
export function simulationRecoveryTotals(entries:readonly Entry[]){
  const synthetic=entries.filter(e=>e.executionMode==="simulation"&&!e.paymentEvent.isRealRazorpayObject);
  const recovered=synthetic.filter(e=>e.outcome==="recovered");
  const amount=recovered.reduce((sum,e)=>sum+e.amountRecovered,0);
  const risk=synthetic.reduce((sum,e)=>sum+e.paymentEvent.amount,0);
  return {
    scope:"synthetic_simulation",
    total_simulated_recovery:amount,
    simulated_recovered_count:recovered.length,
    simulated_recovery_rate:risk>0?amount/risk:0,
    // These compatibility fields deliberately describe real funds, not a simulated override.
    total_verified_revenue_recovered:0,
    confirmed_payment_count:0,
    confirmed_recovery_rate:0,
    total_amount_confirmed_recovered:0,
    real_object_count:0,
    synthetic_event_count:synthetic.length,
  };
}
