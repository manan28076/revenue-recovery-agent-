// Relative URLs keep credentials on the local dashboard origin. Vite proxies /api in development.
export const API_BASE = "";
export function getSecret(){return sessionStorage.getItem("SIMULATION_ACCESS_TOKEN")||"";}
export function setSecret(token:string){
  if(token)sessionStorage.setItem("SIMULATION_ACCESS_TOKEN",token);
  else sessionStorage.removeItem("SIMULATION_ACCESS_TOKEN");
  localStorage.removeItem("ADMIN_API_SECRET"); // discard credentials saved by older demo builds
}
export function apiFetch(path:string,init:RequestInit={}){
  if(!path.startsWith("/api/")||path.startsWith("//"))throw new Error("Only local API paths are permitted.");
  const headers=new Headers(init.headers);
  const token=getSecret();
  if(token)headers.set("Authorization","Bearer "+token);
  return fetch(path,{...init,headers,cache:"no-store",redirect:"error"});
}
