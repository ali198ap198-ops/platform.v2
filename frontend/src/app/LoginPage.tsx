import { useState, type FormEvent } from "react";
import { Wrench } from "lucide-react";
import { CONNECTION_ERROR_MESSAGE, loginErrorMessage } from "../api/errors";
import type { Session } from "../api/session";

// Where someone without an account starts: the website's "Kom igång"
// (demo, register the company, contact). The demo build points it at
// the site it is published with.
const SIGNUP_URL =
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_SIGNUP_URL ||
  "https://havra.se/kom-igang/";

// Demo build: one tap signs in as a role, so a visitor need not know the
// demo accounts (the banner above still lists them). A demo built with
// VITE_DEMO_LOGINS=0 (the copy on the public website) shows neither: only
// someone who has been given an account can sign in.
const DEMO = import.meta.env.VITE_DEMO === "1" && import.meta.env.VITE_DEMO_LOGINS !== "0";
const DEMO_ROLES: [string, string, string][] = [
  ["Tekniker", "patrik@demo.se", "Jobb, tid och delar i mobilen"],
  ["Kontor", "kontor@demo.se", "Arbetsordrar och fakturaunderlag"],
  ["Lager", "lager@demo.se", "Saldo, inköp och inventering"],
  ["Chef", "admin@demo.se", "Ser allt"],
];

type Props = {
  session: Pick<Session, "login">;
  onSignedIn: (token: string) => void;
};

function LoginPage({ session, onSignedIn }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await signIn(email, password);
  }

  async function signIn(email: string, password: string) {
    setError("");
    setBusy(true);
    try {
      let response: Response;
      try {
        response = await session.login(email, password);
      } catch {
        // fetch only throws when the server cannot be reached.
        throw new Error(CONNECTION_ERROR_MESSAGE);
      }
      // A proxy error page is not JSON; the generic message is used then.
      const data: unknown = await response.json().catch(() => ({}));
      const detail = data && typeof data === "object" && "detail" in data ? data.detail : undefined;
      if (!response.ok) throw new Error(loginErrorMessage(response.status, detail));
      const token = data && typeof data === "object" && "access_token" in data ? data.access_token : null;
      if (typeof token !== "string") throw new Error(loginErrorMessage(response.status, undefined));
      setPassword("");
      onSignedIn(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : CONNECTION_ERROR_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={(event) => void submit(event)}>
        <Wrench size={42} aria-hidden="true" />
        <h1>Fältkoll</h1>
        <p>Logga in för att se dina jobb</p>

        {DEMO && (
          <div className="login-demo">
            <p>Prova demon direkt som</p>
            <div className="login-demo-roles">
              {DEMO_ROLES.map(([label, account, hint]) => (
                <button
                  key={account}
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void signIn(account, "Demo1234!")}
                >
                  <strong>{label}</strong>
                  <small>{hint}</small>
                </button>
              ))}
            </div>
            <p className="login-demo-or">eller logga in med ett konto</p>
          </div>
        )}

        <label htmlFor="email">E-postadress</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="namn@foretag.se"
          required
        />

        <label htmlFor="password">Lösenord</label>
        <input
          id="password"
          type={showPassword ? "text" : "password"}
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Ditt lösenord"
          required
        />
        <label className="login-show">
          <input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} />
          Visa lösenordet
        </label>

        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Loggar in..." : "Logga in"}
        </button>

        <details className="login-help">
          <summary>Glömt lösenordet?</summary>
          <p>
            Be den som är administratör hos er att sätta ett nytt lösenord under Användare. Är du själv administratör:
            mejla <a href="mailto:kontakta@havra.se">kontakta@havra.se</a> från din registrerade adress så hjälper vi
            dig.
          </p>
        </details>
        <p className="login-signup">
          Har ni inget konto? <a href={SIGNUP_URL}>Kom igång</a>
        </p>
      </form>
    </div>
  );
}

export default LoginPage;
