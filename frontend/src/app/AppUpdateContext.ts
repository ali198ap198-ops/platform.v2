import { createContext } from "react";
import { NO_UPDATES, type AppUpdates } from "./appUpdate";

/** The app's new-version state; without a service worker never ready. */
export const AppUpdateContext = createContext<AppUpdates>(NO_UPDATES);
