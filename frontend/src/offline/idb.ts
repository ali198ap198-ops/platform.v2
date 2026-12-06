// The phone's own storage (IndexedDB): the last answers the app got, so
// that orders, parts and locations open without a connection, and the
// changes that wait to be sent (the sync queue).
//
// Imports name their .ts files so `node --test` can load this module.

import type { QueueEntry } from "./queue.ts";

const DB_NAME = "faltkoll";
const DB_VERSION = 1;
const RESPONSES = "responses";
const QUEUE = "queue";

// Answers older than this are not shown offline and are deleted.
export const RESPONSE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type StoredResponse = {
  // `${userId} ${path}`: each user sees only their own answers.
  key: string;
  userId: string;
  path: string;
  data: unknown;
  savedAt: number;
};

export type OfflineDb = {
  saveResponse(userId: string, path: string, data: unknown, savedAt: number): Promise<void>;
  loadResponse(userId: string, path: string, now: number): Promise<StoredResponse | undefined>;
  /** Deletes every stored answer of the user (sign-out) and old ones of everybody. */
  forgetResponses(userId: string | null, now: number): Promise<void>;
  putEntry(entry: QueueEntry): Promise<void>;
  deleteEntry(id: string): Promise<void>;
  entries(): Promise<QueueEntry[]>;
};

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RESPONSES)) {
        const responses = db.createObjectStore(RESPONSES, { keyPath: "key" });
        responses.createIndex("userId", "userId");
        responses.createIndex("savedAt", "savedAt");
      }
      if (!db.objectStoreNames.contains(QUEUE)) {
        const queue = db.createObjectStore(QUEUE, { keyPath: "id" });
        queue.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB could not be opened"));
    // Another tab holds an older version open; it closes on versionchange.
    request.onblocked = () => undefined;
  });
}

/** The app's IndexedDB, or null where the browser has none (private
 * windows in some browsers): the app then works online only. */
export function openOfflineDb(factory: IDBFactory | null | undefined = globalThis.indexedDB): OfflineDb | null {
  if (!factory) return null;
  let opened: Promise<IDBDatabase> | null = null;
  const db = () => {
    opened ??= open(factory).then((database) => {
      // A newer version in another tab: let it upgrade, open again later.
      database.onversionchange = () => {
        database.close();
        opened = null;
      };
      return database;
    });
    return opened;
  };

  return {
    async saveResponse(userId, path, data, savedAt) {
      const transaction = (await db()).transaction(RESPONSES, "readwrite");
      transaction.objectStore(RESPONSES).put({ key: `${userId} ${path}`, userId, path, data, savedAt } satisfies StoredResponse);
      await done(transaction);
    },
    async loadResponse(userId, path, now) {
      const transaction = (await db()).transaction(RESPONSES, "readonly");
      const stored = (await promised(transaction.objectStore(RESPONSES).get(`${userId} ${path}`))) as StoredResponse | undefined;
      if (!stored || now - stored.savedAt > RESPONSE_MAX_AGE_MS) return undefined;
      return stored;
    },
    async forgetResponses(userId, now) {
      const transaction = (await db()).transaction(RESPONSES, "readwrite");
      const store = transaction.objectStore(RESPONSES);
      if (userId !== null) {
        const keys = await promised(store.index("userId").getAllKeys(IDBKeyRange.only(userId)));
        for (const key of keys) store.delete(key);
      }
      const old = await promised(store.index("savedAt").getAllKeys(IDBKeyRange.upperBound(now - RESPONSE_MAX_AGE_MS)));
      for (const key of old) store.delete(key);
      await done(transaction);
    },
    async putEntry(entry) {
      const transaction = (await db()).transaction(QUEUE, "readwrite");
      transaction.objectStore(QUEUE).put(entry);
      await done(transaction);
    },
    async deleteEntry(id) {
      const transaction = (await db()).transaction(QUEUE, "readwrite");
      transaction.objectStore(QUEUE).delete(id);
      await done(transaction);
    },
    async entries() {
      const transaction = (await db()).transaction(QUEUE, "readonly");
      const all = (await promised(transaction.objectStore(QUEUE).index("createdAt").getAll())) as QueueEntry[];
      return all;
    },
  };
}
