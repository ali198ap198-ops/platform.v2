import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { serviceWorkerPlugin } from './build/serviceWorker.ts'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    // The demo build (an artifact page) runs without a service worker.
    plugins: env.VITE_DEMO === '1' ? [react()] : [react(), serviceWorkerPlugin(env.VITE_API_URL)],
  }
})
