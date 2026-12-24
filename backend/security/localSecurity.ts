import {createHash,timingSafeEqual} from "node:crypto";
import type {RequestHandler} from "express";
import cors from "cors";

export type Role="operator"|"viewer";
type Env=NodeJS.ProcessEnv;
const local=(host:string)=>host==="127.0.0.1"||host==="localhost";
const fail=(field:string):never=>{throw new Error("Invalid local simulation configuration: "+field);};
function localUrl(env:Env,key:string,protocols:string[],kind:"postgres"|"redis"|"http"){
  let u:URL;
  try{u=new URL(env[key]||"");}catch{return fail(key);}
  if(!protocols.includes(u.protocol)||!local(u.hostname)||u.hash||!u.port&&kind!=="http")fail(key);
  if(kind==="postgres"&&(!/^\/(?:revenue_recovery|recovery_[a-z0-9_]+)$/.test(u.pathname)||!u.username||
     Array.from(u.searchParams.keys()).some(k=>!["schema","connection_limit","pool_timeout"].includes(k))||
     (u.searchParams.has("schema")&&u.searchParams.get("schema")!=="public")))fail(key);
  if(kind==="redis"&&(!/^\/[0-9]+$/.test(u.pathname)||u.search||u.username||u.password))fail(key);
  if(kind==="http"&&(u.username||u.password||u.pathname!=="/"||u.search))fail(key);
}
function integer(env:Env,key:string,def:number,min:number,max:number){
  const raw=env[key]??String(def);
  if(!/^\d+$/.test(raw))return fail(key);
  const value=Number(raw);
  if(!Number.isSafeInteger(value)||value<min||value>max)return fail(key);
  return value;
}
export function isRenderDemo(env:Env=process.env){return env.SIMULATION_RUNTIME==="render_demo";}
const cloudFail=(field:string):never=>{throw new Error("Invalid Render synthetic demo configuration: "+field);};
const renderInternal=(host:string,prefix:string)=>new RegExp("^"+prefix+"-[a-z0-9-]{8,100}$").test(host);
function cloudUrl(env:Env,key:string){
  try{return new URL(env[key]||"");}catch{return cloudFail(key);}
}
export function validateRenderRedisUrl(env:Env=process.env){
  if(!isRenderDemo(env))return cloudFail("SIMULATION_RUNTIME");
  const u=cloudUrl(env,"SIMULATION_REDIS_URL");
  // Preserve the managed broker's supplied ACL username (or password-only AUTH).
  // Always require a password and tightly restrict the host, port and DB index.
  if(u.protocol!=="redis:"||!renderInternal(u.hostname,"red")||(u.port&&u.port!=="6379")||
    !u.password||u.hash||u.search||!["","/","/0"].includes(u.pathname))
    cloudFail("SIMULATION_REDIS_URL (authenticated internal Key Value URL required)");
  if(env.SIMULATION_QUEUE_NAME!=="recovery-cloud-demo-v1")cloudFail("SIMULATION_QUEUE_NAME");
}
export function origins(env:Env=process.env):Set<string>{
  if(isRenderDemo(env)){
    const u=cloudUrl(env,"CORS_ORIGIN");
    if(u.protocol!=="https:"||u.port||!/^([a-z0-9-]+)\.vercel\.app$/.test(u.hostname)||u.origin!==env.CORS_ORIGIN)
      cloudFail("CORS_ORIGIN (exact HTTPS Vercel origin required)");
    return new Set([u.origin]);
  }
  const result=new Set<string>();
  const raw=env.CORS_ORIGIN??"http://localhost:5173,http://127.0.0.1:5173";
  for(const value of raw.split(",").map(x=>x.trim()).filter(Boolean)){
    let u:URL;
    try{u=new URL(value);}catch{return fail("CORS_ORIGIN");}
    if(u.protocol!=="http:"||!local(u.hostname)||u.origin!==value||!u.port)fail("CORS_ORIGIN");
    result.add(u.origin);
  }
  return result;
}
export function rateConfig(env:Env=process.env){
  const cloud=isRenderDemo(env);
  return {windowMs:integer(env,"SIMULATION_RATE_WINDOW_MS",60000,cloud?60000:1000,300000),
    requests:integer(env,"SIMULATION_RATE_REQUESTS",cloud?600:12000,1,cloud?1200:100000),
    mutations:integer(env,"SIMULATION_RATE_MUTATIONS",cloud?30:600,1,cloud?60:100000),
    rejected:integer(env,"SIMULATION_RATE_REJECTED",30,1,cloud?60:10000)};
}
function strong(token:string|undefined){return !!token&&/^[A-Za-z0-9._~-]{24,256}$/.test(token)&&!/(replace|placeholder|changeme|example|your_secure)/i.test(token);}
export function validateLocalRuntime(env:Env=process.env,api=true){
  if(env.SIMULATION_RUNTIME && env.SIMULATION_RUNTIME!=="local")fail("SIMULATION_RUNTIME");
  localUrl(env,"DATABASE_URL",["postgresql:","postgres:"],"postgres");
  localUrl(env,"SIMULATION_REDIS_URL",["redis:"],"redis");
  localUrl(env,"ML_SERVICE_URL",["http:"],"http");
  if(env.SIMULATION_QUEUE_ENABLED!=="true")fail("SIMULATION_QUEUE_ENABLED");
  if(env.SIMULATION_LEGACY_FIXTURE_MODE==="true"||env.SIMULATION_LEGACY_QUEUE_FIXTURE_MODE==="true")fail("legacy fixture mode");
  if(api){
    if(!strong(env.ADMIN_API_SECRET))fail("ADMIN_API_SECRET");
    if(env.VIEWER_API_SECRET&&(!strong(env.VIEWER_API_SECRET)||env.VIEWER_API_SECRET===env.ADMIN_API_SECRET))fail("VIEWER_API_SECRET");
    origins(env);rateConfig(env);integer(env,"PORT",4000,1,65535);
  }
  // Supported executable entrypoints never use external payment or LLM credentials.
  for(const key of ["RAZORPAY_KEY_ID","RAZORPAY_KEY_SECRET","RAZORPAY_WEBHOOK_SECRET","GEMINI_API_KEY"]){
    if(env[key]&&!(env.PHASE2_DISPOSABLE_POSTGRES==="yes"&&env[key]==="fixture-only"))fail(key);
  }
}
/** Strict opt-in to a separately provisioned, synthetic-only Render demo. */
export function validateRenderRuntime(env:Env=process.env){
  if(!isRenderDemo(env)||env.SIMULATION_CLOUD_CONFIRM!=="isolated_synthetic")cloudFail("SIMULATION_RUNTIME / SIMULATION_CLOUD_CONFIRM");
  const db=cloudUrl(env,"DATABASE_URL");
  if(!["postgres:","postgresql:"].includes(db.protocol)||!renderInternal(db.hostname,"dpg")||
    (db.port&&db.port!=="5432")||db.pathname!=="/recovery_demo"||db.username!=="recovery_demo_user"||
    !db.password||db.hash||Array.from(db.searchParams.keys()).some(k=>k!=="schema")||
    (db.searchParams.has("schema")&&db.searchParams.get("schema")!=="public"))
    cloudFail("DATABASE_URL (dedicated internal recovery_demo database required)");
  validateRenderRedisUrl(env);
  if(env.ML_SERVICE_URL!=="http://127.0.0.1:8001")cloudFail("ML_SERVICE_URL");
  if(env.SIMULATION_QUEUE_ENABLED!=="true"||env.SIMULATION_SERVE_DASHBOARD!=="false"||
    env.SIMULATION_WORKER_CONCURRENCY!=="1")cloudFail("demo flags / worker concurrency");
  for(const k of ["SIMULATION_LEGACY_FIXTURE_MODE","SIMULATION_LEGACY_QUEUE_FIXTURE_MODE","PHASE2_DISPOSABLE_POSTGRES","PHASE2_DISPOSABLE_REDIS"]){
    if(env[k]&&env[k]!=="false")cloudFail(k);
  }
  for(const k of ["RAZORPAY_KEY_ID","RAZORPAY_KEY_SECRET","RAZORPAY_WEBHOOK_SECRET","GEMINI_API_KEY"]){
    if(env[k])cloudFail(k);
  }
  if(!strong(env.ADMIN_API_SECRET)||!strong(env.VIEWER_API_SECRET)||env.ADMIN_API_SECRET===env.VIEWER_API_SECRET)
    cloudFail("separate access tokens");
  origins(env);rateConfig(env);integer(env,"PORT",10000,1024,65535);
}
function equal(a:string,b:string){
  return timingSafeEqual(createHash("sha256").update(a).digest(),createHash("sha256").update(b).digest());
}
export function roleFor(header:string|undefined,env:Env=process.env):Role|null{
  const token=header?.match(/^Bearer ([A-Za-z0-9._~-]{1,256})$/)?.[1];
  if(!token)return null;
  const admin=env.ADMIN_API_SECRET,viewer=env.VIEWER_API_SECRET;
  const op=equal(token,admin||"not-configured-operator");
  const view=equal(token,viewer||"not-configured-viewer");
  return admin&&op?"operator":viewer&&view?"viewer":null;
}
export function securityHeaders():RequestHandler{
  return (req,res,next)=>{
    res.set({"X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer",
      "Cross-Origin-Resource-Policy":"same-origin","Permissions-Policy":"camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy":req.path.startsWith("/api")?"default-src 'none'; frame-ancestors 'none'":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
    res.set("Cache-Control","no-store");next();
  };
}
export function localCors(env:Env=process.env):RequestHandler{
  const allowed=origins(env);
  const middleware=cors({origin:(origin,cb)=>cb(null,!!origin),methods:["GET","HEAD","POST","OPTIONS"],
    allowedHeaders:["Authorization","Content-Type","Idempotency-Key"],exposedHeaders:["X-Request-Id","Retry-After","RateLimit-Limit","RateLimit-Remaining","Location"],maxAge:600});
  return (req,res,next)=>{
    const origin=req.get("Origin");
    // The built dashboard sends its own origin on POST; exact loopback host/port only.
    const sameOrigin=!isRenderDemo(env)&&(origin===("http://127.0.0.1:"+req.socket.localPort)||origin===("http://localhost:"+req.socket.localPort));
    if(origin&&!allowed.has(origin)&&!sameOrigin)return res.status(403).json({error:"Origin not allowed."});
    middleware(req,res,next);
  };
}
export function apiGuard(env:Env=process.env,now=Date.now):RequestHandler{
  const cfg=rateConfig(env);
  const buckets=new Map<string,{count:number;until:number}>();
  function consume(key:string,limit:number,res:Parameters<RequestHandler>[1]){
    const time=now();let b=buckets.get(key);
    if(!b||b.until<=time){b={count:0,until:time+cfg.windowMs};buckets.set(key,b);}
    res.set({"RateLimit-Limit":String(limit),"RateLimit-Remaining":String(Math.max(0,limit-b.count-1))});
    if(b.count>=limit){res.set("Retry-After",String(Math.max(1,Math.ceil((b.until-time)/1000))));res.status(429).json({error:"Request rate limit exceeded."});return false;}
    b.count++;return true;
  }
  return (req,res,next)=>{
    if(!env.ADMIN_API_SECRET)return res.status(503).json({error:"Operator access not configured."});
    const role=roleFor(req.get("Authorization"),env);
    if(!role){
      if(!consume("anonymous",cfg.rejected,res))return;
      res.set("WWW-Authenticate",'Bearer realm="local-simulation"');
      return res.status(401).json({error:"Invalid or missing access token."});
    }
    const read=req.method==="GET"||req.method==="HEAD";
    if(!consume(role,cfg.requests,res))return;
    if(!read&&role!=="operator")return res.status(403).json({error:"Operator access required."});
    if(!read&&!consume("mutation",cfg.mutations,res))return;
    if(req.method!=="POST"&&!read){res.set("Allow","GET, HEAD, POST");return res.status(405).json({error:"Method not allowed."});}
    if(req.method==="POST"&&!req.is("application/json"))return res.status(415).json({error:"application/json required."});
    res.locals.role=role;next();
  };
}
export function exactObject(value:unknown,keys:string[],required:string[]=keys):value is Record<string,unknown>{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const actual=Object.keys(value);
  return actual.every(k=>keys.includes(k))&&required.every(k=>Object.prototype.hasOwnProperty.call(value,k));
}
