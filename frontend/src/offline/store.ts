// The phone's offline state: whether it has a connection, the changes that
// wait to be sent, and sending them (the sync).
//
// The API client asks it for kept answers and hands it changes that can
// wait (OfflineHooks in ../api/client.ts). The sync sends the waiting
// changes oldest first, each with its own Idempotency-Key, so a change
// that already reached the server is not made again:
// - delivered, or answered "already saved": removed from the queue;
// - no connection, the session ended, or the server is busy or failing
//   (408, 429, 5xx): the sync stops and tries again later;
// - refused (any other 4xx, e.g. the job was closed meanwhile): the entry
//   stays, marked failed with the reason, until the user removes it.
//   Nothing is dropped without the user seeing it.
//
// Imports name their .ts files so `node --test` can load this module.

import type { OfflineHooks } from "../api/client.ts";
import { ApiError, ConnectionError } from "../api/errors.ts";
import type { OfflineDb } from "./idb.ts";
import { classify, requestOf, toQueuedBody, withPressTime, withTextTime, type QueueEntry } from "./queue.ts";

// The server's answer to a change it already has, but whose first answer
// it did not keep (backend/app/core/idempotency.py).
const ALREADY_SAVED = "The change was already saved";
// How often the sync tries again while changes wait.
export const RETRY_MS = 30_000;

export type SyncState = {
  // The phone has a network and the server answered the last request.
  online: boolean;
  // The signed-in user's changes on the phone, oldest first.
  entries: QueueEntry[];
  syncing: boolean;
  // When the last change was delivered.
  lastDelivered: number | null;
};

export type Deliver = (path: string, options: RequestInit) => Promise<unknown>;

export type OfflineStore = OfflineHooks & {
  state(): SyncState;
  subscribe(listener: () => void): () => void;
  /** Whose answers and changes are used; null when signed out. */
  setUser(userId: string | null): Promise<void>;
  setDeliver(deliver: Deliver): void;
  sync(): Promise<void>;
  /** Removes a change from the phone without sending it. */
  discard(id: string): Promise<void>;
  /** Sends a refused change again, e.g. once the job is reopened. */
  retry(id: string): Promise<void>;
  /** Sign-out: deletes the user's kept answers; their waiting changes
   * stay and are sent when they sign in again. */
  signOut(): Promise<void>;
  /** The browser reports a network, or none. */
  setNetwork(available: boolean): void;
};

function retryable(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 401 || error.status === 408 || error.status === 429 || error.status >= 500;
  return true;
}

function alreadySaved(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.detail === ALREADY_SAVED;
}

// Who was signed in in this tab, so that a reload without a connection
// (before /auth/me can answer) still finds that user's kept answers. In
// sessionStorage, like the access token, so it goes with the tab.
const USER_KEY = "offline-user";

export function createOfflineStore(
  db: OfflineDb | null,
  options: { now?: () => number; network?: boolean; remember?: Pick<Storage, "getItem" | "setItem" | "removeItem"> } = {},
): OfflineStore {
  const now = options.now ?? Date.now;
  const remember = options.remember ?? null;
  const listeners = new Set<() => void>();
  let userId: string | null = remember?.getItem(USER_KEY) ?? null;
  let all: QueueEntry[] = [];
  let network = options.network ?? true;
  let reachable = true;
  let syncing: Promise<void> | null = null;
  let lastDelivered: number | null = null;
  let deliver: Deliver | null = null;
  let snapshot: SyncState | null = null;

  function notify() {
    snapshot = null;
    for (const listener of [...listeners]) listener();
  }

  function mine(): QueueEntry[] {
    return all.filter((entry) => entry.userId === userId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  async function update(entry: QueueEntry) {
    all = all.map((each) => (each.id === entry.id ? entry : each));
    await db?.putEntry(entry);
  }

  async function remove(id: string) {
    all = all.filter((each) => each.id !== id);
    await db?.deleteEntry(id);
  }

  async function run() {
    for (const entry of mine()) {
      if (entry.state !== "pending" || !deliver || entry.userId !== userId) continue;
      try {
        await deliver(entry.path, requestOf(entry));
        await remove(entry.id);
        lastDelivered = now();
        notify();
      } catch (error) {
        if (alreadySaved(error)) {
          await remove(entry.id);
          notify();
          continue;
        }
        if (retryable(error)) {
          if (!(error instanceof ConnectionError)) await update({ ...entry, attempts: entry.attempts + 1 });
          notify();
          return;
        }
        await update({
          ...entry,
          state: "failed",
          attempts: entry.attempts + 1,
          error: error instanceof Error ? error.message : String(error),
        });
        notify();
      }
    }
  }

  const store: OfflineStore = {
    state() {
      snapshot ??= { online: network && reachable, entries: mine(), syncing: syncing !== null, lastDelivered };
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async setUser(next) {
      userId = next;
      if (next) remember?.setItem(USER_KEY, next);
      else remember?.removeItem(USER_KEY);
      all = db ? await db.entries().catch(() => all) : all;
      notify();
    },
    setDeliver(next) {
      deliver = next;
    },
    sync() {
      if (syncing) return syncing;
      if (!network || !userId || !deliver || !mine().some((entry) => entry.state === "pending")) return Promise.resolve();
      syncing = run().finally(() => {
        syncing = null;
        notify();
      });
      notify();
      return syncing;
    },
    async discard(id) {
      await remove(id);
      notify();
    },
    async retry(id) {
      const entry = all.find((each) => each.id === id);
      if (!entry) return;
      const { error: _reason, ...rest } = entry;
      await update({ ...rest, state: "pending" });
      notify();
      await store.sync();
    },
    async signOut() {
      const leaving = userId;
      await store.setUser(null);
      if (leaving) await db?.forgetResponses(leaving, now()).catch(() => undefined);
    },
    setNetwork(available) {
      if (available === network) return;
      network = available;
      if (available) reachable = true;
      notify();
    },

    // OfflineHooks, used by the API client.
    async load(path) {
      if (!db || !userId) return undefined;
      return (await db.loadResponse(userId, path, now()))?.data;
    },
    save(path, data) {
      if (!db || !userId) return;
      // A full disk only means less is kept offline.
      db.saveResponse(userId, path, data, now()).catch(() => undefined);
    },
    async enqueue(path, request, key) {
      if (!db || !userId) return false;
      const method = (request.method ?? "GET").toUpperCase();
      const body = toQueuedBody(request.body);
      if (!body) return false;
      const what = classify(method, path, body);
      if (!what) return false;
      const createdAt = now();
      const entry: QueueEntry = {
        id: key,
        userId,
        kind: what.kind,
        method,
        path,
        body: withTextTime(what.kind, withPressTime(what.kind, body, createdAt), createdAt),
        createdAt,
        target: what.target,
        state: "pending",
        attempts: 0,
      };
      await db.putEntry(entry);
      all = [...all.filter((each) => each.id !== key), entry];
      notify();
      return true;
    },
    online() {
      return network;
    },
    reached(answered) {
      if (answered === reachable) return;
      reachable = answered;
      notify();
    },
  };
  return store;
}
