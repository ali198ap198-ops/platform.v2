// The one way the app talks to the API.
//
// `request` sends JSON (or a FormData body as multipart) with the session's
// access token and returns the parsed answer, or a File for a file answer
// (an image, a PDF, a CSV or Excel report). A failed answer throws an
// ApiError with the server's message; no connection throws an Error with
// CONNECTION_ERROR_MESSAGE.
//
// GET answers are kept in a cache keyed by path, so a page opened again
// shows what it showed last while it fetches the current data (see
// useApiQuery in ./query.ts). Two GETs of the same path at the same time
// share one request. Every successful change (any other method) marks the
// whole cache stale and tells the open queries to fetch again, so no page
// keeps showing data a change has made wrong. File answers (photos, PDFs)
// are never kept. The cache is emptied when the session ends, so the next
// user never sees the last one's data.
//
// Every change is sent with an Idempotency-Key, so the server makes it at
// most once however often it is sent. With `offline` hooks (the phone's
// storage, src/offline/), a GET without a connection answers with what was
// stored last, and a change sent with `queue: true` that can wait
// (src/offline/queue.ts) is queued when there is no connection: request()
// then resolves with a QueuedChange instead of the server's answer.
//
// Imports name their .ts files so `node --test` can load this module.

import { ApiError, ConnectionError, formatApiErrorDetail } from "./errors.ts";
import { newIdempotencyKey } from "./idempotency.ts";
import { SessionExpiredError, type Session } from "./session.ts";
import { fileNameFrom, isFileType } from "../shared/download.ts";

// `queue: true`: a change that may wait on the phone when there is no
// connection; the caller then gets a QueuedChange and shows it as waiting.
export type RequestOptions = RequestInit & { queue?: boolean };

export type ApiRequest = (path: string, options?: RequestOptions) => Promise<unknown>;

type Entry = {
  // Present once an answer has arrived.
  data?: unknown;
  // When `data` arrived; 0 once a change has made it stale.
  receivedAt: number;
  // The GET in flight, shared by everyone who asks meanwhile.
  pending?: Promise<unknown>;
  // Bumped by clear(), so an answer to a request sent before it is dropped.
  generation: number;
  // The number of changes made when `pending` was sent. A GET asked for
  // after a later change does not share it, since its answer may predate
  // the change.
  sentAfter?: number;
};

/** What request() resolves with when a change was queued on the phone. */
export type QueuedChange = { queued: true; id: string };

export function isQueued(result: unknown): result is QueuedChange {
  return typeof result === "object" && result !== null && (result as Partial<QueuedChange>).queued === true;
}

/** The phone's storage, as the client uses it (src/offline/store.ts). */
export type OfflineHooks = {
  /** What GET `path` answered last, kept on the phone. */
  load(path: string): Promise<unknown>;
  save(path: string, data: unknown): void;
  /** Queues a change sent with `key`; false when it cannot wait. */
  enqueue(path: string, options: RequestInit, key: string): Promise<boolean>;
  /** False while the phone knows it has no network. */
  online(): boolean;
  /** Called after each request: whether the server answered. */
  reached(reached: boolean): void;
};

export type ApiClient = {
  request: ApiRequest;
  /** Sends a change as it is, never queued: for the sync queue. */
  deliver(path: string, options: RequestInit): Promise<unknown>;
  /** The last answer to GET `path`, if any, without fetching. */
  peek(path: string): unknown;
  /** Whether the last answer is newer than `maxAgeMs`. */
  isFresh(path: string, maxAgeMs: number): boolean;
  /** Called after every successful change and after clear(). */
  subscribe(listener: () => void): () => void;
  /** Forgets every answer: on sign-out, and before another user signs in. */
  clear(): void;
};

function isGet(options: RequestInit): boolean {
  return (options.method ?? "GET").toUpperCase() === "GET";
}

async function parse(response: Response): Promise<unknown> {
  if (response.ok && isFileType(response.headers.get("Content-Type"))) {
    const blob = await response.blob();
    return new File([blob], fileNameFrom(response.headers.get("Content-Disposition")), { type: blob.type });
  }
  // A proxy's error page is not JSON; the generic message is used then.
  const data: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data && typeof data === "object" && "detail" in data ? data.detail : undefined;
    throw new ApiError(formatApiErrorDetail(detail) || "Något gick fel.", response.status, detail);
  }
  return data;
}

export function createApiClient(
  session: Pick<Session, "fetch">,
  now: () => number = Date.now,
  offline: OfflineHooks | null = null,
): ApiClient {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let generation = 0;
  let changes = 0;

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  async function send(path: string, options: RequestInit): Promise<unknown> {
    const headers = new Headers(options.headers);
    // No Content-Type for FormData: the browser sets the boundary.
    if (!(options.body instanceof FormData) && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await session.fetch(path, { ...options, headers });
    } catch (err) {
      if (err instanceof SessionExpiredError) throw err;
      offline?.reached(false);
      throw new ConnectionError();
    }
    offline?.reached(true);
    return parse(response);
  }

  // Without a connection: the answer kept in memory, else on the phone.
  async function stored(path: string, error: unknown): Promise<unknown> {
    const kept = entries.get(path)?.data;
    if (kept !== undefined) return kept;
    const saved = offline ? await offline.load(path).catch(() => undefined) : undefined;
    if (saved === undefined) throw error;
    return saved;
  }

  function get(path: string, options: RequestInit): Promise<unknown> {
    const entry = entries.get(path);
    if (entry?.pending && entry.generation === generation && entry.sentAfter === changes) return entry.pending;
    const sentIn = generation;
    const pending = send(path, options).then(
      (data) => {
        const current = entries.get(path);
        // Kept only if nothing newer replaced it and the cache was not cleared.
        if (sentIn === generation && current?.pending === pending) {
          if (data instanceof Blob) entries.delete(path);
          else {
            entries.set(path, { data, receivedAt: now(), generation });
            offline?.save(path, data);
          }
        }
        return data;
      },
      (error: unknown) => {
        const current = entries.get(path);
        if (current?.pending === pending) {
          if (current.data === undefined) entries.delete(path);
          else entries.set(path, { data: current.data, receivedAt: current.receivedAt, generation: current.generation });
        }
        if (error instanceof ConnectionError && sentIn === generation) return stored(path, error);
        throw error;
      },
    );
    entries.set(path, { data: entry?.data, receivedAt: entry?.receivedAt ?? 0, pending, generation, sentAfter: changes });
    return pending;
  }

  function changed() {
    changes += 1;
    for (const entry of entries.values()) entry.receivedAt = 0;
    notify();
  }

  async function deliver(path: string, options: RequestInit): Promise<unknown> {
    const data = await send(path, options);
    changed();
    return data;
  }

  async function queue(path: string, options: RequestInit, key: string, error: Error): Promise<QueuedChange> {
    if (!offline || !(await offline.enqueue(path, options, key))) throw error;
    // Pages fetch again; without a connection they show what is kept, with
    // the queued change on top.
    changed();
    return { queued: true, id: key };
  }

  async function request(path: string, options: RequestOptions = {}): Promise<unknown> {
    const { queue: mayWait = false, ...init } = options;
    if (isGet(init)) return get(path, init);
    const headers = new Headers(init.headers);
    const key = headers.get("Idempotency-Key") ?? newIdempotencyKey();
    headers.set("Idempotency-Key", key);
    const keyed = { ...init, headers };
    if (mayWait && offline && !offline.online()) return queue(path, keyed, key, new ConnectionError());
    try {
      return await deliver(path, keyed);
    } catch (error) {
      // The server may or may not have it; sent again with the same key,
      // it is made once.
      if (mayWait && error instanceof ConnectionError) return queue(path, keyed, key, error);
      throw error;
    }
  }

  return {
    request,
    deliver,
    peek(path) {
      return entries.get(path)?.data;
    },
    isFresh(path, maxAgeMs) {
      const entry = entries.get(path);
      return entry !== undefined && entry.data !== undefined && entry.receivedAt > 0 && now() - entry.receivedAt <= maxAgeMs;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      generation += 1;
      entries.clear();
      notify();
    },
  };
}
