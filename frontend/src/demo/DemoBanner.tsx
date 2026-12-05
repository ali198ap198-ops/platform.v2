import { useState } from "react";
import { resetDemo } from "./install";

// Shown above the app in the demo build: what this is and how to sign in.
function DemoBanner() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <div className="demo-banner">
      <span>
        <strong>Demoversion</strong> med påhittad data. Lösenord <code>Demo1234!</code> för{" "}
        <code>patrik@demo.se</code> (tekniker) och <code>kontor@demo.se</code> (kontor).
      </span>
      {open ? (
        <span className="demo-banner-actions">
          Börja om med ny demodata?
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await resetDemo();
              try {
                window.sessionStorage.removeItem("access_token");
              } catch {
                // No storage: the reload signs out anyway.
              }
              window.location.reload();
            }}
          >
            Ja, återställ
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            Avbryt
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setOpen(true)}>
          Återställ demodata
        </button>
      )}
    </div>
  );
}

export default DemoBanner;
