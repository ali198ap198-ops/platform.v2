// Demo build only (VITE_DEMO=1): answers the app's API calls in the browser
// with demoServer.ts and keeps each tester's data between visits. Inside a
// Claude artifact the data is saved in the artifact's database, per signed-in
// person (so a phone and a computer share it); elsewhere in localStorage.

import { handle, seedState, type DemoState } from "./demoServer";

const STORAGE_KEY = "faltkoll-demo-state";

type DbDoc = {
  get: () => Promise<unknown>;
  set: (value: Record<string, unknown>) => Promise<unknown>;
};
type Db = { collection: (path: string) => { doc: (id: string) => DbDoc } };
type ClaudeRuntime = { use: (name: string) => Promise<unknown> };

let state: DemoState = seedState();
let saveRemote: ((value: DemoState) => Promise<unknown>) | null = null;
let saveTimer: number | undefined;
let writing: Promise<unknown> = Promise.resolve();
// Set when the database answered too late: its data is then ignored.
let gaveUp = false;

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

// A sandboxed page may have no usable storage: the app still needs one for
// its session token.
function ensureStorage(name: "sessionStorage" | "localStorage") {
  try {
    const storage = window[name];
    storage.setItem("__demo_probe", "1");
    storage.removeItem("__demo_probe");
  } catch {
    try {
      Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
    } catch {
      // Nothing more to do; the app shows its own error.
    }
  }
}

function readLocal(): DemoState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as DemoState) : null;
    return parsed && parsed.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocal(value: DemoState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the data lives until the page closes.
  }
}

function scheduleSave() {
  writeLocal(state);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    writing = writing.then(() => saveRemote?.(state)).catch(() => undefined);
  }, 400);
}

async function connectArtifactDb(): Promise<boolean> {
  const runtime = (window as unknown as { claude?: ClaudeRuntime }).claude;
  if (!runtime?.use) return false;
  const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 10000));
  const [db, user] = (await Promise.race([
    Promise.all([runtime.use("db"), runtime.use("user")]),
    timeout.then(() => [null, null]),
  ])) as [Db | null, { id: () => Promise<string> } | null];
  if (!db || !user) return false;

  const userId = await user.id();
  if (!userId) return false;
  const doc = db.collection(`data/users/${userId}`).doc("faltkoll-demo");
  const snapshot = (await doc.get()) as { exists: boolean; data: () => Record<string, unknown> | undefined };
  const value = snapshot.exists ? snapshot.data()?.state : undefined;
  if (gaveUp) return false;
  if (typeof value === "string") {
    const parsed = JSON.parse(value) as DemoState;
    if (parsed.version === 1) state = parsed;
  }
  const save = (current: DemoState) =>
    doc.set({ state: JSON.stringify(current), saved_at: new Date().toISOString() });
  // A viewer who may not write (view-only sharing) keeps the data in this
  // browser only.
  if (typeof value !== "string") {
    try {
      await save(state);
    } catch {
      return false;
    }
  }
  if (gaveUp) return false;
  saveRemote = save;
  return true;
}

let ready: Promise<void> = Promise.resolve();

/** Back to the original demo data; the caller reloads the page. */
export async function resetDemo() {
  state = seedState();
  writeLocal(state);
  window.clearTimeout(saveTimer);
  await writing;
  await saveRemote?.(state).catch(() => undefined);
}

export function installDemo(apiUrl: string) {
  ensureStorage("sessionStorage");
  ensureStorage("localStorage");
  state = readLocal() ?? seedState();
  // Give the artifact's database ten seconds; without it the data stays in
  // this browser.
  ready = Promise.race([
    connectArtifactDb().catch(() => false),
    new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 10000)),
  ]).then((connected) => {
    if (!connected) {
      gaveUp = true;
      saveRemote = null;
    }
  });

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(apiUrl)) return realFetch(input, init);
    await ready;

    const headers = new Headers(init.headers);
    const auth = headers.get("Authorization");
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
    let body: Record<string, unknown> = {};
    if (typeof init.body === "string" && init.body) {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    const { response, changed } = handle(state, init.method ?? "GET", url.slice(apiUrl.length), body, token);
    if (changed) scheduleSave();
    // A short pause, like a network, so loading states show.
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: { "Content-Type": "application/json" },
    });
  };
}
