// Shared by the app and the service worker the build writes
// (build/serviceWorker.ts): where the worker is served and the message
// that lets a waiting worker take over.
export const SERVICE_WORKER_FILE = "sw.js";
export const ACTIVATE_MESSAGE = "activate-update";
