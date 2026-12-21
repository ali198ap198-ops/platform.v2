import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./design/tokens.css";
import "./design/base.css";
import "./design/components.css";
import "./app/app.css";
import "./shared/jobs.css";
import "./warehouse/warehouse.css";
import "./setup/setup.css";
import "./office/schedule.css";
import "./ai/ai.css";
import { applyTheme, readTheme } from "./design/theme.ts";

// Before the first paint, so a dark choice never flashes light.
applyTheme(readTheme());

const element = document.getElementById("root");
if (!element) throw new Error("index.html has no #root element");
const root = createRoot(element);

// The demo build (VITE_DEMO=1) answers the API in the browser (src/demo/);
// it is installed before the app's modules load, since the session takes
// fetch when it is created. The normal build leaves src/demo/ out.
async function start() {
  if (import.meta.env.VITE_DEMO === "1") {
    const [{ installDemo }, { default: DemoBanner }, { API_URL }] = await Promise.all([
      import("./demo/install.ts"),
      import("./demo/DemoBanner.tsx"),
      import("./api/session.ts"),
    ]);
    installDemo(API_URL);
    const { default: App } = await import("./app/App.tsx");
    root.render(
      <StrictMode>
        <DemoBanner />
        <App />
      </StrictMode>,
    );
    return;
  }
  const { default: App } = await import("./app/App.tsx");
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
