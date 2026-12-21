// Demo build only (VITE_DEMO=1): answers the app's API calls in the browser
// (server.ts) and keeps the tester's data between visits.
//
// Inside a Claude artifact the data is saved in the artifact's database,
// one copy per signed-in person, so a phone and a computer share it: a
// change made on the phone shows on the computer when its page is opened
// again. Elsewhere, and if the database does not answer, the data stays in
// this browser (localStorage). Without a network (flight mode) the API
// does not answer either, so the app's offline mode can be tried.

import { STATE_VERSION, type State } from "./core.ts";
import { addInvitedUsers, seedState } from "./seed.ts";
import { handle, type Cookie, type DemoAnswer, type Upload } from "./server.ts";

const STORAGE_KEY = "faltkoll-demo-state";
// The "refresh cookie": who is signed in in this browser.
const COOKIE_KEY = "faltkoll-demo-refresh";
const DEVICE_KEY = "faltkoll-demo-device";
const DB_TIMEOUT_MS = 10_000;
// Like a network, so loading states show.
const LATENCY_MS = 80;
// Photos are scaled down to this many pixels on the longest side.
const PICTURE_MAX = 1280;

type Snapshot = { exists: boolean; data: () => Record<string, unknown> | undefined };
type DbDoc = { get: () => Promise<Snapshot>; set: (value: Record<string, unknown>) => Promise<unknown> };
type Db = { collection: (path: string) => { doc: (id: string) => DbDoc } };
type ClaudeRuntime = { use: (name: string) => Promise<unknown> };

let state: State = seedState();
let remote: DbDoc | null = null;
// When this browser last saved or loaded the shared copy.
let remoteSavedAt = "";
let saveTimer: number | undefined;
let writing: Promise<unknown> = Promise.resolve();
let ready: Promise<void> = Promise.resolve();
// One request at a time, as one database transaction after another.
let queue: Promise<unknown> = Promise.resolve();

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

// A sandboxed page may have no usable storage; the app still needs one for
// its session.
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

// IndexedDB keeps the offline copies; where the page may not use it, the
// app runs without them.
function ensureIndexedDb() {
  try {
    if (window.indexedDB) return;
  } catch {
    // Reading it threw: blocked.
  }
  try {
    Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true });
  } catch {
    // Left as it is.
  }
}

function parseState(raw: unknown): State | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as State;
    return parsed && parsed.version === STATE_VERSION ? addInvitedUsers(parsed) : null;
  } catch {
    return null;
  }
}

function readLocal(): State | null {
  try {
    return parseState(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeLocal(value: State) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the data lives until the page closes.
  }
}

function device(): string {
  try {
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "this-browser";
  }
}

async function saveRemote(value: State) {
  if (!remote) return;
  const savedAt = new Date().toISOString();
  await remote.set({ state: JSON.stringify(value), saved_at: savedAt, device: device() });
  remoteSavedAt = savedAt;
}

function scheduleSave() {
  writeLocal(state);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    writing = writing.then(() => saveRemote(state)).catch(() => undefined);
  }, 300);
}

async function connectArtifactDb(): Promise<boolean> {
  const runtime = (window as unknown as { claude?: ClaudeRuntime }).claude;
  if (!runtime?.use) return false;
  const [db, user] = (await Promise.all([runtime.use("db"), runtime.use("user")])) as [
    Db | null,
    { id: () => Promise<string> } | null,
  ];
  if (!db || !user) return false;
  const userId = await user.id();
  if (!userId) return false;
  const doc = db.collection(`data/users/${userId}`).doc("faltkoll-demo");
  const snapshot = await doc.get();
  const data = snapshot.exists ? snapshot.data() : undefined;
  const shared = parseState(data?.state);
  if (shared) {
    state = shared;
    writeLocal(state);
    remoteSavedAt = typeof data?.saved_at === "string" ? data.saved_at : "";
    remote = doc;
    return true;
  }
  // First visit (or older demo data): this browser's data becomes the
  // shared copy. A viewer who may not write keeps it in this browser.
  remote = doc;
  try {
    await saveRemote(state);
  } catch {
    remote = null;
    return false;
  }
  return true;
}

// Another device saved since this page loaded: open with its data. Called
// when the page is shown again, so nothing typed is lost.
async function pickUpOtherDevice() {
  if (!remote || document.visibilityState !== "visible") return;
  await writing;
  try {
    const snapshot = await remote.get();
    const data = snapshot.exists ? snapshot.data() : undefined;
    const savedAt = typeof data?.saved_at === "string" ? data.saved_at : "";
    if (!savedAt || savedAt <= remoteSavedAt || data?.device === device()) return;
    const shared = parseState(data?.state);
    if (!shared) return;
    writeLocal(shared);
    window.location.reload();
  } catch {
    // The database did not answer: keep going with this browser's data.
  }
}

const cookie: Cookie = {
  get: () => {
    try {
      return window.localStorage.getItem(COOKIE_KEY);
    } catch {
      return null;
    }
  },
  set: (userId) => {
    try {
      if (userId) window.localStorage.setItem(COOKIE_KEY, userId);
      else window.localStorage.removeItem(COOKIE_KEY);
    } catch {
      // No storage: the session ends with the page.
    }
  },
};

/** Back to the original demo data; the caller reloads the page. Everyone is
 * signed out, and what the app kept offline is forgotten, since it belongs
 * to the old data. */
export async function resetDemo() {
  window.clearTimeout(saveTimer);
  await writing;
  state = seedState();
  writeLocal(state);
  await saveRemote(state).catch(() => undefined);
  cookie.set(null);
  try {
    window.sessionStorage.removeItem("access_token");
    window.localStorage.removeItem("offline-user");
  } catch {
    // No storage to clear.
  }
  await new Promise<void>((resolve) => {
    try {
      const request = window.indexedDB?.deleteDatabase("faltkoll");
      if (!request) return resolve();
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

// -------------------------
// Requests
// -------------------------

async function scaledPicture(file: File, max = PICTURE_MAX): Promise<Upload["picture"]> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    // A PNG keeps its transparency (a logo); a JPEG has none, so it is
    // drawn on white.
    const png = file.type === "image/png" ? (context.drawImage(bitmap, 0, 0, width, height), canvas.toDataURL("image/png")) : undefined;
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    if (!png) context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return { dataUrl: canvas.toDataURL("image/jpeg", 0.8), width, height, png };
  } catch {
    return null;
  }
}

async function readForm(body: FormData): Promise<Record<string, string | Upload>> {
  const form: Record<string, string | Upload> = {};
  for (const [field, value] of body.entries()) {
    if (typeof value === "string") {
      form[field] = value;
      continue;
    }
    const bytes = new Uint8Array(await value.arrayBuffer());
    form[field] = {
      name: value.name,
      type: value.type,
      size: value.size,
      bytes,
      picture: value.type.startsWith("image/") ? await scaledPicture(value) : null,
    };
  }
  return form;
}

function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "-").replace(/["\\]/g, "-");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function toResponse(answer: DemoAnswer): Response {
  const headers = new Headers(answer.headers);
  if (answer.file) {
    headers.set("Content-Type", answer.file.mediaType);
    headers.set("Content-Disposition", contentDisposition(answer.file.name, answer.file.inline ?? false));
    headers.set("Cache-Control", "no-store");
    const bytes = new Uint8Array(answer.file.bytes);
    return new Response(bytes.buffer, { status: answer.status, headers });
  }
  if (answer.status === 204 || answer.json === undefined) return new Response(null, { status: answer.status, headers });
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(answer.json), { status: answer.status, headers });
}

export function installDemo(apiUrl: string) {
  ensureStorage("sessionStorage");
  ensureStorage("localStorage");
  ensureIndexedDb();
  state = readLocal() ?? seedState();
  writeLocal(state);
  // Ten seconds for the artifact's database; without it the data stays in
  // this browser.
  ready = Promise.race([
    connectArtifactDb().catch(() => false),
    new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), DB_TIMEOUT_MS)),
  ]).then((connected) => {
    if (!connected) remote = null;
  });
  document.addEventListener("visibilitychange", () => void pickUpOtherDevice());

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(apiUrl)) return realFetch(input, init);
    // Flight mode: no answer, as from a server out of reach.
    if (!navigator.onLine) throw new TypeError("Failed to fetch");
    await ready;

    const headers = new Headers(init.headers);
    const auth = headers.get("Authorization");
    const body = init.body;
    const request = {
      method: init.method ?? "GET",
      url: url.slice(apiUrl.length),
      token: auth?.startsWith("Bearer ") ? auth.slice(7) : null,
      idempotencyKey: headers.get("Idempotency-Key"),
      text: typeof body === "string" ? body : "",
      form: body instanceof FormData ? await readForm(body) : null,
    };

    const answered = queue.then(async () => {
      const { answer, next } = await handle(state, request, cookie);
      if (next) {
        state = next;
        scheduleSave();
      }
      return answer;
    });
    queue = answered.catch(() => undefined);
    const answer = await answered;
    await new Promise((resolve) => window.setTimeout(resolve, LATENCY_MS));
    return toResponse(answer);
  };
}
