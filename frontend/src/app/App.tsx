import { useEffect, useState } from "react";
import { BrowserRouter, HashRouter } from "react-router";
import { createApiClient } from "../api/client";
import { ApiContext } from "../api/query";
import { API_URL, createSession } from "../api/session";
import { openOfflineDb } from "../offline/idb";
import { OfflineContext } from "../offline/OfflineContext";
import { RETRY_MS, createOfflineStore } from "../offline/store";
import type { AppUser } from "../shared/types";
import { NO_UPDATES, startAppUpdates } from "./appUpdate";
import AppRoutes from "./AppRoutes";
import LoginPage from "./LoginPage";
import { SERVICE_WORKER_FILE } from "./serviceWorkerProtocol";
import { AppUpdateContext } from "./AppUpdateContext";

// One session, one offline store (the phone's storage and the changes
// waiting to be sent) and one API client for the whole app. Who was signed
// in is remembered across restarts (localStorage), so the app can open for
// them without a connection; signing out forgets it.
const session = createSession({ apiUrl: API_URL });
const offline = createOfflineStore(openOfflineDb(), {
  network: typeof navigator === "undefined" ? true : navigator.onLine,
  remember: typeof localStorage === "undefined" ? undefined : localStorage,
});
const client = createApiClient(session, Date.now, offline);
offline.setDeliver(client.deliver);

// The service worker keeps the app itself on the phone, so it starts
// without a connection. Production builds only: in development it would
// serve stale code.
// The demo build (an artifact page) has no service worker and keeps the
// address after #, since the page's own address cannot change.
const DEMO = import.meta.env.VITE_DEMO === "1";
const Router = DEMO ? HashRouter : BrowserRouter;

const updates =
  import.meta.env.PROD && !DEMO && typeof navigator !== "undefined" && "serviceWorker" in navigator
    ? startAppUpdates({
        container: navigator.serviceWorker,
        scriptUrl: import.meta.env.BASE_URL + SERVICE_WORKER_FILE,
        reload: () => window.location.reload(),
        every: (callback, ms) => window.setInterval(callback, ms),
      })
    : NO_UPDATES;

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function App() {
  const [token, setToken] = useState<string | null>(session.token());
  const [user, setUser] = useState<AppUser | null>(null);
  const [profileError, setProfileError] = useState("");

  // Everything the last user saw goes with them: their data in the cache
  // and on the phone, and who they were. Their waiting changes stay on the
  // phone and are sent when they sign in again.
  function signedOut() {
    void offline.signOut();
    client.clear();
    setToken(null);
    setUser(null);
    setProfileError("");
  }

  // The waiting changes are sent when the network comes back, when the app
  // is opened again, and every RETRY_MS while any wait.
  useEffect(() => {
    const online = () => {
      offline.setNetwork(true);
      void offline.sync();
    };
    const lost = () => offline.setNetwork(false);
    const visible = () => {
      if (document.visibilityState === "visible") void offline.sync();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", lost);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => void offline.sync(), RETRY_MS);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", lost);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
    };
  }, []);

  // The signed-in user's kept answers and waiting changes; send what waits.
  // Who they are is kept too, so the app opens without a connection.
  useEffect(() => {
    if (!user) return;
    void offline.setUser(user.id).then(() => {
      offline.save("/auth/me", user);
      return offline.sync();
    });
  }, [user]);

  // Signed out elsewhere (refresh refused): back to the login form.
  useEffect(() => session.onEnded(signedOut), []);

  // A reload or a new tab without an access token: the refresh cookie may
  // still hold a session. Without a connection the app opens for the user
  // who was signed in on this device, with what the device keeps; their
  // changes wait, and the first request that reaches the server renews the
  // session from the cookie (or ends it, back to the sign-in).
  useEffect(() => {
    if (session.token()) return;
    let cancelled = false;
    session.refresh().then(
      (renewed) => {
        if (renewed && !cancelled) setToken(renewed);
      },
      () =>
        offline.load("/auth/me").then((kept) => {
          if (kept && !cancelled) setUser(kept as AppUser);
        }),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Who is signed in, once per sign-in.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    client.request("/auth/me").then(
      (data) => {
        if (!cancelled) setUser(data as AppUser);
      },
      (err: unknown) => {
        if (!cancelled) setProfileError(errorText(err, "Kunde inte hämta användarprofilen."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  function logout() {
    // Ends the session on the server too; the local state goes regardless.
    void session.logout().catch(() => undefined);
    signedOut();
  }

  return (
    <ApiContext.Provider value={client}>
      <OfflineContext.Provider value={offline}>
      <AppUpdateContext.Provider value={updates}>
      <Router>
        {!token && !user ? (
          <LoginPage
            session={session}
            onSignedIn={(signedIn) => {
              client.clear();
              setToken(signedIn);
            }}
          />
        ) : !user ? (
          <div className="login-page">
            <div className="login-card" role="status">
              {profileError ? (
                <>
                  <p className="notice error">{profileError}</p>
                  <button type="button" className="button secondary" onClick={logout}>
                    Logga ut
                  </button>
                </>
              ) : (
                <p>Hämtar...</p>
              )}
            </div>
          </div>
        ) : (
          <AppRoutes user={user} onLogout={logout} />
        )}
      </Router>
      </AppUpdateContext.Provider>
      </OfflineContext.Provider>
    </ApiContext.Provider>
  );
}

export default App;
