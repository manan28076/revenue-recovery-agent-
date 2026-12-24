import {randomBytes} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {validateLocalRuntime} from "../security/localSecurity";
import {parse} from "dotenv";
import {resolve} from "node:path";
const root=resolve(__dirname,"../.."),path=resolve(root,".env");
try{
  const value=(readFileSync(resolve(root,".env.example"),"utf8"))
    .replace('ADMIN_API_SECRET=""','ADMIN_API_SECRET="'+randomBytes(32).toString("hex")+'"')
    .replace('VIEWER_API_SECRET=""','VIEWER_API_SECRET="'+randomBytes(32).toString("hex")+'"');
  validateLocalRuntime(parse(value));
  writeFileSync(path,value,{flag:"wx",mode:0o600});
  console.log("Created local .env with separate random access tokens. Read those tokens locally; do not commit this file.");
}catch(err){
  if((err as NodeJS.ErrnoException).code==="EEXIST")console.error("Existing .env was not overwritten. Review it manually against .env.example.");
  else console.error("Local configuration setup failed.");
  process.exitCode=1;
}
