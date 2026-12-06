import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIVATE_MESSAGE,
  CACHE_PREFIX,
  apiPrefixFrom,
  buildVersion,
  installServiceWorker,
  precacheFiles,
  serviceWorkerSource,
  type ExtendableEvent,
  type FetchEvent,
  type MessageEvent,
  type WorkerCache,
  type WorkerConfig,
  type WorkerScope,
} from "../build/serviceWorker.ts";
import { startAppUpdates } from "../src/app/appUpdate.ts";

const ORIGIN = "https://app.example.se";
const CONFIG: WorkerConfig = {
  version: "v2",
  files: ["/index.html", "/assets/index-abc.js", "/assets/BarcodeScanner-def.js"],
  base: "/",
  apiPrefix: "/api/",
  navigationTimeoutMs: 50,
  cachePrefix: CACHE_PREFIX,
  activateMessage: ACTIVATE_MESSAGE,
};

type Listener = (event: never) => void;

function fakeWorker(network: (request: Request) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Listener>();
  const fetched: string[] = [];
  let skipped = false;
  let claimed = false;
  const keyOf = (request: Request | string) => new URL(typeof request === "string" ? request : request.url, ORIGIN).pathname;
  const scope: WorkerScope = {
    location: { origin: ORIGIN },
    caches: {
      async open(name) {
        const store = stores.get(name) ?? new Map<string, Response>();
        stores.set(name, store);
        const cache: WorkerCache = {
          async addAll(paths) {
            for (const path of paths) store.set(path, new Response(`cached ${path}`));
          },
          async match(request, options) {
            // Like a real cache with the server's "Vary: Origin": a page's
            // request carries an Origin the install request did not.
            if (!options?.ignoreVary) return undefined;
            return store.get(keyOf(request))?.clone();
          },
        };
        return cache;
      },
      async keys() {
        return [...stores.keys()];
      },
      async delete(name) {
        return stores.delete(name);
      },
    },
    clients: {
      async claim() {
        claimed = true;
      },
    },
    fetch(request) {
      fetched.push(keyOf(request));
      return network(request);
    },
    async skipWaiting() {
      skipped = true;
    },
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, listener);
    },
  } as WorkerScope;
  installServiceWorker(scope, CONFIG);

  async function lifecycle(type: "install" | "activate") {
    const waits: Promise<unknown>[] = [];
    const event: ExtendableEvent = { waitUntil: (promise) => waits.push(promise) };
    (listeners.get(type) as (event: ExtendableEvent) => void)(event);
    await Promise.all(waits);
  }

  /** The worker's answer, or null when it leaves the request to the browser. */
  async function request(path: string, init: { method?: string; mode?: "navigate" | "cors"; origin?: string } = {}) {
    let answer: Promise<Response> | null = null;
    const request = new Request((init.origin ?? ORIGIN) + path, { method: init.method ?? "GET" });
    // Request's mode cannot be set to "navigate" from a constructor.
    Object.defineProperty(request, "mode", { value: init.mode ?? "cors" });
    const event: FetchEvent = {
      request,
      waitUntil: () => undefined,
      respondWith: (response) => {
        answer = response;
      },
    };
    (listeners.get("fetch") as (event: FetchEvent) => void)(event);
    return answer === null ? null : await (answer as Promise<Response>);
  }

  function message(data: unknown) {
    const waits: Promise<unknown>[] = [];
    const event: MessageEvent = { data, waitUntil: (promise) => waits.push(promise) };
    (listeners.get("message") as (event: MessageEvent) => void)(event);
    return Promise.all(waits);
  }

  return {
    stores,
    fetched,
    lifecycle,
    request,
    message,
    skipped: () => skipped,
    claimed: () => claimed,
  };
}

const offline = () => Promise.reject(new TypeError("Failed to fetch"));

test("precacheFiles keeps every built file but source maps and the worker, under base", () => {
  assert.deepEqual(
    precacheFiles(["sw.js", "index.html", "assets/index-abc.js", "assets/index-abc.js.map", "icons/icon-192.png"], "/"),
    ["/assets/index-abc.js", "/icons/icon-192.png", "/index.html"],
  );
  assert.deepEqual(precacheFiles(["index.html"], "/app/"), ["/app/index.html"]);
});

test("buildVersion changes with a file's content and not with the order of files", () => {
  const a = { path: "index.html", content: new TextEncoder().encode("one") };
  const b = { path: "assets/x.js", content: new TextEncoder().encode("two") };
  assert.equal(buildVersion([a, b]), buildVersion([b, a]));
  assert.notEqual(buildVersion([a, b]), buildVersion([{ ...a, content: new TextEncoder().encode("ONE") }, b]));
});

test("apiPrefixFrom gives a same-origin prefix only for a path", () => {
  assert.equal(apiPrefixFrom("/api"), "/api/");
  assert.equal(apiPrefixFrom("/api/"), "/api/");
  assert.equal(apiPrefixFrom("http://localhost:8000"), "");
  assert.equal(apiPrefixFrom(undefined), "");
});

test("serviceWorkerSource calls the worker with the build's settings", () => {
  const source = serviceWorkerSource(CONFIG);
  assert.match(source, /^\/\* Fältkoll service worker/);
  assert.ok(source.includes(JSON.stringify(CONFIG)));
  assert.ok(source.includes("(self, "));
});

test("install caches every file of the build, the scanner included", async () => {
  const worker = fakeWorker(offline);
  await worker.lifecycle("install");
  assert.deepEqual([...worker.stores.get(CACHE_PREFIX + "v2")!.keys()], CONFIG.files);
});

test("activate removes older app caches and leaves other caches alone", async () => {
  const worker = fakeWorker(offline);
  worker.stores.set(CACHE_PREFIX + "v1", new Map());
  worker.stores.set("something-else", new Map());
  await worker.lifecycle("install");
  await worker.lifecycle("activate");
  assert.deepEqual([...worker.stores.keys()].sort(), [CACHE_PREFIX + "v2", "something-else"]);
  assert.ok(worker.claimed());
});

test("built files come from the cache without the network, whatever the Vary header", async () => {
  const worker = fakeWorker(offline);
  await worker.lifecycle("install");
  const response = await worker.request("/assets/BarcodeScanner-def.js");
  assert.equal(await response!.text(), "cached /assets/BarcodeScanner-def.js");
  assert.deepEqual(worker.fetched, []);
});

test("a page load uses the network when it answers", async () => {
  const worker = fakeWorker(async () => new Response("fresh page"));
  await worker.lifecycle("install");
  const response = await worker.request("/jobb/12", { mode: "navigate" });
  assert.equal(await response!.text(), "fresh page");
});

test("a page load without a connection gets the cached app", async () => {
  const worker = fakeWorker(offline);
  await worker.lifecycle("install");
  const response = await worker.request("/jobb/12", { mode: "navigate" });
  assert.equal(await response!.text(), "cached /index.html");
});

test("a page load on a network that does not answer gets the cached app after the timeout", async () => {
  const worker = fakeWorker(() => new Promise<Response>(() => undefined));
  await worker.lifecycle("install");
  const response = await worker.request("/lager", { mode: "navigate" });
  assert.equal(await response!.text(), "cached /index.html");
});

test("a page load before anything is cached waits for the network", async () => {
  let answer: (response: Response) => void = () => undefined;
  const worker = fakeWorker(() => new Promise<Response>((resolve) => (answer = resolve)));
  const pending = worker.request("/", { mode: "navigate" });
  setTimeout(() => answer(new Response("slow page")), 100);
  assert.equal(await (await pending)!.text(), "slow page");
});

test("the API, other origins, writes and unknown files are left to the browser", async () => {
  const worker = fakeWorker(offline);
  await worker.lifecycle("install");
  assert.equal(await worker.request("/api/work-orders"), null);
  assert.equal(await worker.request("/api/docs", { mode: "navigate" }), null);
  assert.equal(await worker.request("/assets/index-abc.js", { origin: "https://cdn.example.com" }), null);
  assert.equal(await worker.request("/assets/index-abc.js", { method: "POST" }), null);
  assert.equal(await worker.request("/assets/old-chunk.js"), null);
});

test("a waiting worker takes over only on the app's message", async () => {
  const worker = fakeWorker(offline);
  await worker.message("something else");
  assert.equal(worker.skipped(), false);
  await worker.message(ACTIVATE_MESSAGE);
  assert.equal(worker.skipped(), true);
});

function fakeContainer(hasController: boolean) {
  const listeners = new Map<string, () => void>();
  const registrationListeners = new Map<string, () => void>();
  const posted: unknown[] = [];
  const waitingWorker = { postMessage: (message: unknown) => posted.push(message) } as unknown as ServiceWorker;
  const registration = {
    waiting: null as ServiceWorker | null,
    installing: null as ServiceWorker | null,
    update: async () => registration,
    addEventListener: (type: string, listener: () => void) => registrationListeners.set(type, listener),
  };
  const container = {
    controller: hasController ? ({} as ServiceWorker) : null,
    register: async () => registration as unknown as ServiceWorkerRegistration,
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
  };
  return { container, registration, registrationListeners, listeners, posted, waitingWorker };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("startAppUpdates offers a downloaded version and reloads once it takes over", async () => {
  const fake = fakeContainer(true);
  let reloads = 0;
  const updates = startAppUpdates({
    container: fake.container as never,
    scriptUrl: "/sw.js",
    reload: () => reloads++,
  });
  let notified = 0;
  updates.subscribe(() => notified++);
  await tick();
  assert.equal(updates.ready(), false);

  // A new version downloads in the background.
  const stateListeners: (() => void)[] = [];
  const installing = {
    state: "installing",
    addEventListener: (_type: string, listener: () => void) => stateListeners.push(listener),
  };
  fake.registration.installing = installing as unknown as ServiceWorker;
  fake.registrationListeners.get("updatefound")!();
  installing.state = "installed";
  fake.registration.waiting = fake.waitingWorker;
  stateListeners.forEach((listener) => listener());
  assert.equal(updates.ready(), true);
  assert.equal(notified, 1);

  updates.activate();
  updates.activate();
  assert.deepEqual(fake.posted, [ACTIVATE_MESSAGE]);
  fake.listeners.get("controllerchange")!();
  assert.equal(reloads, 1);
});

test("startAppUpdates does not reload on the first install", async () => {
  const fake = fakeContainer(false);
  fake.registration.waiting = fake.waitingWorker;
  let reloads = 0;
  const updates = startAppUpdates({ container: fake.container as never, scriptUrl: "/sw.js", reload: () => reloads++ });
  await tick();
  assert.equal(updates.ready(), false);
  fake.listeners.get("controllerchange")!();
  assert.equal(reloads, 0);
});

test("startAppUpdates offers a version that was already waiting when the app opened", async () => {
  const fake = fakeContainer(true);
  fake.registration.waiting = fake.waitingWorker;
  const updates = startAppUpdates({ container: fake.container as never, scriptUrl: "/sw.js", reload: () => undefined });
  await tick();
  assert.equal(updates.ready(), true);
});
