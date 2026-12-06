import { useEffect, useState } from "react";
import { BrowserRouter } from "react-router";
import { createApiClient } from "../api/client";
import { ApiContext } from "../api/query";
import { API_URL, createSession } from "../api/session";
import type { AppUser } from "../shared/types";
import AppRoutes from "./AppRoutes";
import LoginPage from "./LoginPage";
import "../App.css";
import "../shared/jobs.css";

// One session and one API client for the whole app.
const session = createSession({ apiUrl: API_URL });
const client = createApiClient(session);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function App() {
  const [token, setToken] = useState<string | null>(session.token());
  const [user, setUser] = useState<AppUser | null>(null);
  const [profileError, setProfileError] = useState("");

  // Everything the last user saw goes with them: their data in the cache
  // and who they were.
  function signedOut() {
    client.clear();
    setToken(null);
    setUser(null);
    setProfileError("");
  }

  // Signed out elsewhere (refresh refused): back to the login form.
  useEffect(() => session.onEnded(signedOut), []);

  // A reload or a new tab without an access token: the refresh cookie may
  // still hold a session.
  useEffect(() => {
    if (session.token()) return;
    void session.refresh().then((renewed) => {
      if (renewed) setToken(renewed);
    });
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
      <BrowserRouter>
        {!token ? (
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
      </BrowserRouter>
    </ApiContext.Provider>
  );
}

export default App;
