/* The service worker that makes Fältkoll start without a connection.
 *
 * A Vite plugin writes dist/sw.js after every production build. The worker
 * pre-caches every file of the build (the app shell, all lazy chunks
 * including the barcode scanner, icons and the manifest) under a cache
 * named after a hash of their contents, so a new build gets a new cache:
 *
 * - Page loads (navigations) go to the network first, so a new release is
 *   picked up at once. Without an answer within NAVIGATION_TIMEOUT_MS the
 *   cached index.html is used, which matches the cached files.
 * - The build's own files are served from the cache; their names carry a
 *   content hash, so a cached copy is never stale.
 * - Everything else, the API above all, is left to the browser. API answers
 *   are kept by the app itself (src/offline), per user, not here.
 *
 * A new worker waits until the app says so ("activate-update", sent when
 * the user presses Uppdatera) or until no page uses the old one. The old
 * cache stays until then, so an open page can still load its lazy chunks. */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";
import { ACTIVATE_MESSAGE, SERVICE_WORKER_FILE } from "../src/app/serviceWorkerProtocol.ts";

export { ACTIVATE_MESSAGE, SERVICE_WORKER_FILE };
export const CACHE_PREFIX = "faltkoll-app-";
export const NAVIGATION_TIMEOUT_MS = 3000;

/* The parts of the worker's global scope the worker uses. Declared here so
 * the worker can be type-checked and tested in Node without the WebWorker
 * library types, which clash with the DOM types the app uses. */
export interface WorkerCache {
  addAll(requests: string[]): Promise<void>;
  match(request: Request | string, options?: { ignoreVary?: boolean }): Promise<Response | undefined>;
}

export interface WorkerCaches {
  open(name: string): Promise<WorkerCache>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface ExtendableEvent {
  waitUntil(promise: Promise<unknown>): void;
}

export interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}

export interface MessageEvent extends ExtendableEvent {
  data: unknown;
}

export interface WorkerScope {
  location: { origin: string };
  caches: WorkerCaches;
  clients: { claim(): Promise<void> };
  fetch(request: Request): Promise<Response>;
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

export interface WorkerConfig {
  /** Names the cache; changes with every build that changes a file. */
  version: string;
  /** Absolute paths of the files to pre-cache, e.g. "/assets/index-abc.js". */
  files: string[];
  /** The app's base path, "/" unless Vite's base is set. */
  base: string;
  /** Same-origin path prefix of the API ("/api/"), or "" when the API is on another origin. */
  apiPrefix: string;
  /** How long a page load waits for the network before using the cache. */
  navigationTimeoutMs: number;
  /** Start of the cache names this worker owns (CACHE_PREFIX). */
  cachePrefix: string;
  /** The message from the app that activates a waiting worker (ACTIVATE_MESSAGE). */
  activateMessage: string;
}

/* The worker itself. The plugin writes this function's source into sw.js
 * and calls it with the worker's global scope, so it must not use anything
 * from outside its own body: no imports, no module constants. */
export function installServiceWorker(scope: WorkerScope, config: WorkerConfig): void {
  const prefix = config.cachePrefix;
  const cacheName = prefix + config.version;
  const shell = config.base + "index.html";
  const precached = new Set(config.files);

  async function fromCache(request: Request): Promise<Response> {
    const cache = await scope.caches.open(cacheName);
    // The files never change (their names carry a hash), so a Vary header
    // from the server (Origin, Accept-Encoding) must not cause a miss.
    const hit = await cache.match(request, { ignoreVary: true });
    return hit ?? scope.fetch(request);
  }

  async function shellFromCache(): Promise<Response> {
    const cache = await scope.caches.open(cacheName);
    const hit = await cache.match(shell, { ignoreVary: true });
    if (hit) return hit;
    throw new Error("Fältkoll is not cached on this device yet");
  }

  async function navigate(request: Request): Promise<Response> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), config.navigationTimeoutMs);
    });
    const network = scope.fetch(request).then(
      (response) => response,
      () => null,
    );
    try {
      const response = await Promise.race([network, timeout]);
      if (response) return response;
      return await shellFromCache();
    } catch (error) {
      // No cached shell: wait for the network after all.
      const response = await network;
      if (response) return response;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  scope.addEventListener("install", (event) => {
    event.waitUntil(scope.caches.open(cacheName).then((cache) => cache.addAll(config.files)));
  });

  scope.addEventListener("activate", (event) => {
    event.waitUntil(
      scope.caches
        .keys()
        .then((names) =>
          Promise.all(names.filter((name) => name.startsWith(prefix) && name !== cacheName).map((name) => scope.caches.delete(name))),
        )
        .then(() => scope.clients.claim()),
    );
  });

  scope.addEventListener("message", (event) => {
    if (event.data === config.activateMessage) event.waitUntil(scope.skipWaiting());
  });

  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return;
    if (config.apiPrefix && url.pathname.startsWith(config.apiPrefix)) return;
    if (request.mode === "navigate") {
      event.respondWith(navigate(request));
    } else if (precached.has(url.pathname)) {
      event.respondWith(fromCache(request));
    }
  });
}

/* The files of a build to pre-cache, as absolute paths under base. Source
 * maps are left out (only developers open them), and so is the worker. */
export function precacheFiles(relativePaths: string[], base: string): string[] {
  return relativePaths
    .map((path) => path.split(sep).join("/"))
    .filter((path) => path !== SERVICE_WORKER_FILE && !path.endsWith(".map"))
    .sort()
    .map((path) => base + path);
}

/* A short hash of the files' names and contents. */
export function buildVersion(files: { path: string; content: Uint8Array }[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/* The same-origin path prefix of the API, from VITE_API_URL: "/api" gives
 * "/api/"; a full URL is another origin, which the worker never sees. */
export function apiPrefixFrom(apiUrl: string | undefined): string {
  if (!apiUrl || !apiUrl.startsWith("/")) return "";
  return apiUrl.endsWith("/") ? apiUrl : apiUrl + "/";
}

export function serviceWorkerSource(config: WorkerConfig): string {
  return [
    "/* Fältkoll service worker, written by the build (frontend/build/serviceWorker.ts). */",
    `(${installServiceWorker.toString()})(self, ${JSON.stringify(config)});`,
    "",
  ].join("\n");
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)));
}

/* Writes dist/sw.js after a production build. */
export function serviceWorkerPlugin(apiUrl: string | undefined): Plugin {
  let outDir = "";
  let base = "/";
  return {
    name: "faltkoll-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      base = config.base;
    },
    closeBundle() {
      const paths = listFiles(outDir).filter((path) => precacheFiles([path], base).length > 0);
      const version = buildVersion(paths.map((path) => ({ path, content: readFileSync(join(outDir, path)) })));
      const source = serviceWorkerSource({
        version,
        files: precacheFiles(paths, base),
        base,
        apiPrefix: apiPrefixFrom(apiUrl),
        navigationTimeoutMs: NAVIGATION_TIMEOUT_MS,
        cachePrefix: CACHE_PREFIX,
        activateMessage: ACTIVATE_MESSAGE,
      });
      writeFileSync(join(outDir, SERVICE_WORKER_FILE), source);
    },
  };
}
