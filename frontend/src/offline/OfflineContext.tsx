// React side of the offline store: its state for the status in the top
// bar, the waiting changes for the pages that show them, and the actions.

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { OfflineStore, SyncState } from "./store.ts";
import type { QueueEntry } from "./queue.ts";

export const OfflineContext = createContext<OfflineStore | null>(null);

const NOTHING: SyncState = { online: true, entries: [], syncing: false, lastDelivered: null };
const subscribeNothing = () => () => undefined;

export function useOfflineStore(): OfflineStore | null {
  return useContext(OfflineContext);
}

/** The offline state; without a store (tests, an old browser) always online
 * with nothing waiting. */
export function useOffline(): SyncState {
  const store = useOfflineStore();
  return useSyncExternalStore(store ? store.subscribe : subscribeNothing, store ? store.state : () => NOTHING);
}

/** The signed-in user's waiting changes for one work order or stock count. */
export function useQueuedFor(target: string | null): QueueEntry[] {
  const { entries } = useOffline();
  return target ? entries.filter((entry) => entry.target === target) : [];
}

/** Calls `reload` each time a waiting change for `target` has been
 * delivered, so the page shows the server's answer instead of its guess. */
export function useReloadWhenDelivered(target: string | null, reload: () => void): void {
  const pending = useQueuedFor(target).filter((entry) => entry.state === "pending").length;
  const before = useRef(pending);
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  useEffect(() => {
    if (pending < before.current) latest.current();
    before.current = pending;
  }, [pending]);
}
