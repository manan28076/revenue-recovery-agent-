import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  envPrefix: "SIMULATION_PUBLIC_",
  server: {host:"127.0.0.1",strictPort:true,proxy:{"/api":{target:"http://127.0.0.1:4000",changeOrigin:false}}},
  test: {
    environment: 'jsdom',
    globals: true,
  }
})
