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
import App from "./app/App.tsx";
import { applyTheme, readTheme } from "./design/theme.ts";

// Before the first paint, so a dark choice never flashes light.
applyTheme(readTheme());

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
