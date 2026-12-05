// The signed-in session in the browser.
//
// The access token (minutes) is kept in memory and in sessionStorage, and
// sent in the Authorization header. The refresh token lives in an httpOnly
// cookie that JavaScript never sees; POST /auth/refresh exchanges it for a
// new access token. A request that gets 401 refreshes once and is retried,
// so an expired access token never signs anyone out by itself.

const STORAGE_KEY = "access_token";

export const SESSION_EXPIRED_MESSAGE = "Din session har gått ut. Logga in igen.";

export class SessionExpiredError extends Error {
  constructor() {
    super(SESSION_EXPIRED_MESSAGE);
    this.name = "SessionExpiredError";
  }
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

export type SessionOptions = {
  apiUrl: string;
  fetch?: typeof globalThis.fetch;
  storage?: Storage;
};

export type Session = {
  token(): string | null;
  /** Signs in; returns the access token. Throws the server's answer on failure. */
  login(email: string, password: string): Promise<Response>;
  /** A new access token from the refresh cookie, or null if the session has ended. */
  refresh(): Promise<string | null>;
  logout(): Promise<void>;
  /** fetch against the API with the access token, refreshing once on 401. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Called when the session has ended and the user must sign in again. */
  onEnded(listener: () => void): () => void;
};

export function createSession(options: SessionOptions): Session {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const storage = options.storage ?? globalThis.sessionStorage;
  const listeners = new Set<() => void>();

  let accessToken: string | null = storage.getItem(STORAGE_KEY);
  // One refresh at a time: parallel 401s share it, so the rotating refresh
  // token is never presented twice (which the server treats as theft).
  let pendingRefresh: Promise<string | null> | null = null;

  function setToken(value: string | null) {
    accessToken = value;
    if (value) storage.setItem(STORAGE_KEY, value);
    else storage.removeItem(STORAGE_KEY);
  }

  function end() {
    setToken(null);
    for (const listener of listeners) listener();
  }

  function url(path: string) {
    return `${options.apiUrl}${path}`;
  }

  async function refresh(): Promise<string | null> {
    if (!pendingRefresh) {
      pendingRefresh = (async () => {
        try {
          const response = await doFetch(url("/auth/refresh"), {
            method: "POST",
            credentials: "include",
          });
          if (!response.ok) {
            setToken(null);
            return null;
          }
          const data = (await response.json()) as { access_token: string };
          setToken(data.access_token);
          return data.access_token;
        } finally {
          pendingRefresh = null;
        }
      })();
    }
    return pendingRefresh;
  }

  function withToken(init: RequestInit, token: string | null): RequestInit {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return { ...init, headers, credentials: "include" };
  }

  return {
    token: () => accessToken,

    async login(email, password) {
      const response = await doFetch(url("/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
        credentials: "include",
      });
      if (response.ok) {
        const data = (await response.clone().json()) as { access_token: string };
        setToken(data.access_token);
      }
      return response;
    },

    refresh,

    async logout() {
      try {
        await doFetch(url("/auth/logout"), { method: "POST", credentials: "include" });
      } finally {
        setToken(null);
      }
    },

    async fetch(path, init = {}) {
      const first = await doFetch(url(path), withToken(init, accessToken));
      if (first.status !== 401) return first;

      const renewed = await refresh();
      if (!renewed) {
        end();
        throw new SessionExpiredError();
      }

      const second = await doFetch(url(path), withToken(init, renewed));
      if (second.status === 401) {
        end();
        throw new SessionExpiredError();
      }
      return second;
    },

    onEnded(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const API_URL: string =
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_API_URL ||
  "http://localhost:8000";
