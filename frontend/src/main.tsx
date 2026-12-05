import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

const root = createRoot(document.getElementById('root')!)

if (import.meta.env.VITE_DEMO === '1') {
  // Demo build: the API runs in the browser (src/demo/). Left out of the
  // normal build.
  void Promise.all([import('./demo/install'), import('./demo/DemoBanner')]).then(
    ([{ installDemo }, { default: DemoBanner }]) => {
      installDemo(import.meta.env.VITE_API_URL || 'http://localhost:8000')
      root.render(
        <StrictMode>
          <DemoBanner />
          <App />
        </StrictMode>,
      )
    },
  )
} else {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
