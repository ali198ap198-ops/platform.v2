// React side of the API client: the client for the signed-in session, and
// useApiQuery for data a page shows.

import { createContext, useContext, useEffect, useState } from "react";
import type { ApiClient } from "./client.ts";

export const ApiContext = createContext<ApiClient | null>(null);

export function useApiClient(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error("useApiClient needs an ApiContext provider");
  return client;
}

export type Query<T> = {
  // The last answer: shown while a newer one is fetched. Undefined until
  // the first one arrives.
  data: T | undefined;
  // Why the last fetch failed; null when it did not.
  error: unknown;
  // True until the first answer or error.
  loading: boolean;
  // Fetches again now.
  reload: () => void;
};

type State = { path: string | null; data: unknown; error: unknown };

/** GET `path` (null: nothing) when the component mounts, when the path
 * changes, after every change made through the client, and on reload().
 * An answer that arrives after the component is gone or the path changed
 * is dropped. */
export function useApiQuery<T>(path: string | null): Query<T> {
  const client = useApiClient();
  const [state, setState] = useState<State>(() => ({ path, data: path ? client.peek(path) : undefined, error: null }));
  const [round, setRound] = useState(0);

  useEffect(() => client.subscribe(() => setRound((value) => value + 1)), [client]);

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    client.request(path).then(
      (data) => {
        if (!cancelled) setState({ path, data, error: null });
      },
      (error: unknown) => {
        if (!cancelled) setState((previous) => ({ path, data: previous.path === path ? previous.data : undefined, error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, path, round]);

  // Right after the path changed, before its answer: what the cache has.
  const current: State = state.path === path ? state : { path, data: path ? client.peek(path) : undefined, error: null };
  return {
    data: current.data as T | undefined,
    error: current.error,
    loading: path !== null && current.data === undefined && current.error === null,
    reload: () => setRound((value) => value + 1),
  };
}
