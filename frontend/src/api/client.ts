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
// Imports name their .ts files so `node --test` can load this module.

import { ApiError, CONNECTION_ERROR_MESSAGE, formatApiErrorDetail } from "./errors.ts";
import { SessionExpiredError, type Session } from "./session.ts";
import { fileNameFrom, isFileType } from "../shared/download.ts";

export type ApiRequest = (path: string, options?: RequestInit) => Promise<unknown>;

type Entry = {
  // Present once an answer has arrived.
  data?: unknown;
  // When `data` arrived; 0 once a change has made it stale.
  receivedAt: number;
  // The GET in flight, shared by everyone who asks meanwhile.
  pending?: Promise<unknown>;
  // Bumped by clear(), so an answer to a request sent before it is dropped.
  generation: number;
};

export type ApiClient = {
  request: ApiRequest;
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

export function createApiClient(session: Pick<Session, "fetch">, now: () => number = Date.now): ApiClient {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let generation = 0;

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  async function send(path: string, options: RequestInit): Promise<unknown> {
    const form = options.body instanceof FormData;
    let response: Response;
    try {
      response = await session.fetch(path, {
        ...options,
        // No Content-Type for FormData: the browser sets the boundary.
        headers: form ? options.headers : { "Content-Type": "application/json", ...options.headers },
      });
    } catch (err) {
      if (err instanceof SessionExpiredError) throw err;
      throw new Error(CONNECTION_ERROR_MESSAGE);
    }
    return parse(response);
  }

  function get(path: string, options: RequestInit): Promise<unknown> {
    const entry = entries.get(path);
    if (entry?.pending && entry.generation === generation) return entry.pending;
    const sentIn = generation;
    const pending = send(path, options).then(
      (data) => {
        const current = entries.get(path);
        // Kept only if nothing newer replaced it and the cache was not cleared.
        if (sentIn === generation && current?.pending === pending) {
          if (data instanceof Blob) entries.delete(path);
          else entries.set(path, { data, receivedAt: now(), generation });
        }
        return data;
      },
      (error: unknown) => {
        const current = entries.get(path);
        if (current?.pending === pending) {
          if (current.data === undefined) entries.delete(path);
          else entries.set(path, { data: current.data, receivedAt: current.receivedAt, generation: current.generation });
        }
        throw error;
      },
    );
    entries.set(path, { data: entry?.data, receivedAt: entry?.receivedAt ?? 0, pending, generation });
    return pending;
  }

  async function request(path: string, options: RequestInit = {}): Promise<unknown> {
    if (isGet(options)) return get(path, options);
    const data = await send(path, options);
    for (const entry of entries.values()) entry.receivedAt = 0;
    notify();
    return data;
  }

  return {
    request,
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
