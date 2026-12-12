import { useState } from "react";
import { roleLabel } from "../shared/roles.ts";
import { DEMO_PASSWORD } from "./core.ts";
import { resetDemo } from "./install.ts";
import { DEMO_USERS } from "./seed.ts";
import "./demo.css";

// VITE_DEMO_LOGINS=0 (the copy on the public website): the accounts and
// their password are not shown to visitors.
const SHOW_LOGINS = import.meta.env.VITE_DEMO_LOGINS !== "0";

// Shown above the app in the demo build: what this is, how to sign in, and
// a way back to the original demo data.
function DemoBanner() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function reset() {
    setBusy(true);
    await resetDemo();
    window.location.reload();
  }

  return (
    <div className="demo-banner" role="region" aria-label="Demo">
      {SHOW_LOGINS ? (
        <details className="demo-banner-logins">
          <summary>
            <strong>Demo</strong> · Inloggningar
          </summary>
          <div className="demo-banner-popover">
            <p>Påhittad data. Lösenord för alla:</p>
            <p>
              <code>{DEMO_PASSWORD}</code>
            </p>
            <ul>
              {DEMO_USERS.map(([email, role]) => (
                <li key={email}>
                  <code>{email}</code> {roleLabel(role).toLowerCase()}
                </li>
              ))}
            </ul>
          </div>
        </details>
      ) : (
        <strong>Demo</strong>
      )}
      {confirming ? (
        <span className="demo-banner-actions">
          Börja om?
          <button type="button" className="demo-banner-button" disabled={busy} onClick={() => void reset()}>
            {busy ? "Återställer..." : "Ja"}
          </button>
          <button type="button" className="demo-banner-button" disabled={busy} onClick={() => setConfirming(false)}>
            Avbryt
          </button>
        </span>
      ) : (
        <button type="button" className="demo-banner-button" onClick={() => setConfirming(true)}>
          Börja om
        </button>
      )}
    </div>
  );
}

export default DemoBanner;
