import {defineConfig} from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({plugins:[react()],test:{environment:"jsdom",include:["acceptance/native.e2e.tsx"],testTimeout:65000,globals:true}});
