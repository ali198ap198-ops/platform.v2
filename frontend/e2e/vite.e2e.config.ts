// The production build, served by `vite preview` with /api passed on to
// the backend, as Caddy does in production (deploy/Caddyfile). Used by the
// end-to-end tests (playwright.config.ts).
import { defineConfig, mergeConfig } from 'vite'
import base from '../vite.config.ts'

export default defineConfig((env) =>
  mergeConfig(base(env), {
    preview: {
      port: 4173,
      strictPort: true,
      proxy: { '/api': { target: 'http://127.0.0.1:8000' } },
    },
  }),
)
