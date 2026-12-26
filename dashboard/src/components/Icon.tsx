import type { CSSProperties, ReactNode } from "react";

export type IconName = "overview" | "audit" | "review" | "operations" | "evidence" | "refresh" | "arrow" | "logout" | "shield" | "lock" | "check" | "clock" | "play" | "wallet" | "layers" | "trend" | "info" | "search" | "close" | "database" | "cpu" | "server";
const paths:Record<IconName,ReactNode>={
  overview:<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
  audit:<><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/></>,
  review:<><circle cx="10" cy="8" r="4"/><path d="M2 20v-2a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v2M18 8l2 2 3-4"/></>,
  operations:<path d="M2 12h4l3-7 5 14 3-7h5"/>,
  evidence:<><path d="M3 3v18h18M8 16v-4m5 4V7m5 9V4"/><path d="m7 8 5-5"/></>,
  refresh:<><path d="M20 11a8 8 0 1 0-2.5 6M20 4v7h-7"/></>,
  arrow:<path d="M4 12h15m-6-6 6 6-6 6"/>,
  logout:<><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5m4-15 6 6-6 6M8 12h12"/></>,
  shield:<><path d="m12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m9 12 2 2 4-4"/></>,
  lock:<><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></>,
  check:<path d="m5 12 4 4L19 6"/>,
  clock:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  play:<path d="m9 5 11 7-11 7z"/>,
  wallet:<><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-6 5h6"/></>,
  layers:<><path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/></>,
  trend:<path d="m3 17 6-6 4 4 8-9m-6 0h6v6"/>,
  info:<><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/></>,
  search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  close:<path d="m6 6 12 12M18 6 6 18"/>,
  database:<><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/></>,
  cpu:<><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/></>,
  server:<><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6m-6 9h6"/></>,
};
export function Icon({name,size=18,className,style}:{name:IconName;size?:number;className?:string;style?:CSSProperties}){
  return <svg aria-hidden="true" className={className} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
