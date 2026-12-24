import type { ReportData } from "../types";

function formatInr(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}
export function RealitySplit({ report }: { report: ReportData }) {
  return (
    <div className="reality-split">
      <div className="reality-split-header">
        <span className="reality-split-title">Simulation ledger · actual funds excluded</span>
      </div>
      <div className="reality-split-row">
        <div className="reality-item">
          <span className="reality-value">{report.real_object_count}</span>
          <span className="reality-key">Actual payment events</span>
        </div>
        <div className="reality-item">
          <span className="reality-value">{report.synthetic_event_count}</span>
          <span className="reality-key">Synthetic events</span>
        </div>
        <div className="reality-item">
          <span className="reality-value" style={{ color: "var(--ledger-green)" }}>
            {report.simulated_recovered_count}
          </span>
          <span className="reality-key">Simulated recovered outcomes</span>
        </div>
        <div className="reality-item">
          <span className="reality-value">{(report.simulated_recovery_rate * 100).toFixed(1)}%</span>
          <span className="reality-key" title="Simulated recovered amount divided by synthetic value at risk; not real funds">
            Simulated recovery rate
          </span>
        </div>
        <div className="reality-item">
          <span className="reality-value">{formatInr(report.total_expected_net_value)}</span>
          <span className="reality-key" title="Sum of the economic decision layer's own expected_net_value across every decision (amount x recovery probability - intervention cost) - directly traceable to this system's actual reasoning, not an invented constant">
            Decision-time expected net value
          </span>
        </div>
      </div>
    </div>
  );
}
