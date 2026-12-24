// The optional public build setting contains only a dedicated Render HTTPS origin,
// never a token. Local builds retain the original same-origin /api behavior.
export function validatedApiOrigin(value:string):string {
  if(!value)return "";
  let url:URL;
  try{url=new URL(value);}catch{throw new Error("Invalid hosted API origin.");}
  if(url.protocol!=="https:"||url.port||!/^([a-z0-9-]+)\.onrender\.com$/.test(url.hostname)||url.origin!==value)
    throw new Error("Expected an exact HTTPS Render API origin.");
  return value;
}
export const API_BASE=validatedApiOrigin(import.meta.env.SIMULATION_PUBLIC_API_ORIGIN??"");
export function resolveApiPath(path:string,base=API_BASE):string{
  const origin=validatedApiOrigin(base);
  const relative=origin&&path.startsWith(origin+"/api/")?path.slice(origin.length):path;
  if(!relative.startsWith("/api/")||relative.includes("\\")||
    !new URL(relative,"https://local.invalid").pathname.startsWith("/api/"))
    throw new Error("Only configured simulation API paths are permitted.");
  return origin+relative;
}
export function getSecret(){return sessionStorage.getItem("SIMULATION_ACCESS_TOKEN")||"";}
export function setSecret(token:string){
  if(token)sessionStorage.setItem("SIMULATION_ACCESS_TOKEN",token);
  else sessionStorage.removeItem("SIMULATION_ACCESS_TOKEN");
  localStorage.removeItem("ADMIN_API_SECRET");
}
export function apiFetch(path:string,init:RequestInit={}){
  const url=resolveApiPath(path);
  const headers=new Headers(init.headers);
  const token=getSecret();
  if(token)headers.set("Authorization","Bearer "+token);
  return fetch(url,{...init,headers,credentials:"omit",cache:"no-store",redirect:"error"});
}
