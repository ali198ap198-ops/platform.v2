import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'
import { defineConfig, loadEnv } from 'vite'
import { serviceWorkerPlugin } from './build/serviceWorker.ts'

// The version sent with feedback: the commit when the build has one (not
// in the Docker image, which has no .git), and the build day.
function appVersion(): string {
  let commit = ''
  try {
    commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    // No git: the day alone.
  }
  return [commit, new Date().toISOString().slice(0, 10)].filter(Boolean).join(' ')
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    // The demo build (an artifact page) runs without a service worker.
    plugins: env.VITE_DEMO === '1' ? [react()] : [react(), serviceWorkerPlugin(env.VITE_API_URL)],
    define: { __APP_VERSION__: JSON.stringify(env.VITE_APP_VERSION || appVersion()) },
  }
})
