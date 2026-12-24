import "dotenv/config";
import {validateRenderRuntime} from "../security/localSecurity";
try {validateRenderRuntime();console.log("Render synthetic demo configuration valid");}
catch(error){console.error(error instanceof Error?error.message:"Invalid demo configuration");process.exitCode=1;}
