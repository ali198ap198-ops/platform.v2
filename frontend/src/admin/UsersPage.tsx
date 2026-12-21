import { useState, type FormEvent } from "react";
import { RefreshCw, Users } from "lucide-react";
import { useApiClient, useApiQuery } from "../api/query";
import { TENANT_MANAGED_ROLES, assignableRoles, canChangeRole, companyManagedRoles, roleLabel, type UserRole } from "../shared/roles";
import type { AppUser } from "../shared/types";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

type Props = { currentUser: AppUser };

// "Användare": a customer administrator's own company, or every tenant for
// a platform administrator.
function UsersPage({ currentUser }: Props) {
  const { request } = useApiClient();
  const users = useApiQuery<AppUser[]>("/users");
  // The company's own user administrator (administrator or workshop
  // manager) gives only the roles below them, in their own company.
  const companyRoles = companyManagedRoles(currentUser.role);
  const tenantAdmin = companyRoles !== null;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>(tenantAdmin ? "technician" : "customer_admin");
  const [tenantId, setTenantId] = useState("");
  const [creating, setCreating] = useState(false);
  // Roles picked in the list but not saved yet.
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UserRole>>({});
  const [updating, setUpdating] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError("");
    const payload: { email: string; password: string; role: UserRole; tenant_id?: string | null } = {
      email: email.trim(),
      password,
      role,
    };
    if (currentUser.role === "platform_admin") payload.tenant_id = role === "platform_admin" ? null : tenantId.trim();
    try {
      await request("/users", { method: "POST", body: JSON.stringify(payload) });
      setEmail("");
      setPassword("");
      setRole(tenantAdmin ? "technician" : "customer_admin");
      setTenantId("");
    } catch (err) {
      setError(errorText(err, "Kunde inte skapa användaren."));
    } finally {
      setCreating(false);
    }
  }

  async function change(user: AppUser, path: string, body: object, fallback: string) {
    setUpdating(user.id);
    setError("");
    try {
      await request(`/users/${encodeURIComponent(user.id)}/${path}`, { method: "PATCH", body: JSON.stringify(body) });
      setRoleDrafts(({ [user.id]: _saved, ...rest }) => rest);
    } catch (err) {
      setError(errorText(err, fallback));
      setRoleDrafts(({ [user.id]: _refused, ...rest }) => rest);
    } finally {
      setUpdating(null);
    }
  }

  const creatable = companyRoles ?? (["platform_admin", "customer_admin", "workshop_manager", ...TENANT_MANAGED_ROLES] as UserRole[]);
  const loadError = users.error !== null ? errorText(users.error, "Kunde inte hämta användarna.") : "";
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <h1>Användare</h1>
          <p>Hantera användare och behörigheter i kundmiljön.</p>
        </div>
        <button type="button" className="button ghost" onClick={users.reload} aria-label="Uppdatera">
          <RefreshCw size={18} aria-hidden="true" />
        </button>
      </div>

      {(error || loadError) && (
        <p className="notice error" role="alert">
          {error || loadError}
        </p>
      )}

      <form className="card form" onSubmit={(event) => void create(event)}>
        <div className="section-heading">
          <Users size={22} aria-hidden="true" />
          <div>
            <h2>Skapa användare</h2>
            <p className="muted">
              {tenantAdmin
                ? "Du kan skapa användare för kontor, lager, tekniker och läsare i ditt företag."
                : "Skapa en användare och ange kundmiljö där det behövs."}
            </p>
          </div>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>E-postadress</span>
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="namn@foretag.se" required />
          </label>
          <label className="field">
            <span>Tillfälligt lösenord</span>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Minst 12 tecken"
              minLength={12}
              required
            />
          </label>
          <label className="field">
            <span>Roll</span>
            <select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
              {creatable.map((option) => (
                <option key={option} value={option}>
                  {roleLabel(option)}
                </option>
              ))}
            </select>
          </label>
          {currentUser.role === "platform_admin" && role !== "platform_admin" && (
            <label className="field">
              <span>Kundmiljöns ID</span>
              <input type="text" value={tenantId} onChange={(event) => setTenantId(event.target.value)} placeholder="UUID för kundmiljön" required />
            </label>
          )}
        </div>
        <div className="actions">
          <button className="button primary" type="submit" disabled={creating}>
            {creating ? "Skapar användare..." : "Skapa användare"}
          </button>
        </div>
        <p className="muted">Lösenordet måste innehålla minst 12 tecken.</p>
      </form>

      <section className="card">
        <h2>Registrerade användare</h2>
        {users.loading ? (
          <p className="muted">Hämtar användare...</p>
        ) : (users.data ?? []).length === 0 ? (
          <p className="muted">Inga användare hittades.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>E-post</th>
                  <th>Roll</th>
                  <th>Status</th>
                  <th>Åtgärder</th>
                </tr>
              </thead>
              <tbody>
                {(users.data ?? []).map((user) => {
                  const isSelf = user.id === currentUser.id;
                  const editable = canChangeRole(currentUser.role, user.role, user.tenant_id);
                  const draft = roleDrafts[user.id] ?? user.role;
                  const busy = updating === user.id;
                  return (
                    <tr key={user.id}>
                      <td>
                        <strong>{user.email}</strong>
                        {isSelf && <span className="tag">Du</span>}
                      </td>
                      <td>
                        {editable ? (
                          <select
                            aria-label={`Roll för ${user.email}`}
                            value={draft}
                            disabled={isSelf || busy}
                            onChange={(event) => setRoleDrafts({ ...roleDrafts, [user.id]: event.target.value as UserRole })}
                          >
                            {assignableRoles(currentUser.role, user.tenant_id).map((option) => (
                              <option key={option} value={option}>
                                {roleLabel(option)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          roleLabel(user.role)
                        )}
                      </td>
                      <td>
                        <span className={`status-pill ${user.is_active ? "success" : "neutral"}`}>{user.is_active ? "Aktiv" : "Inaktiv"}</span>
                      </td>
                      <td>
                        <div className="actions">
                          <button
                            type="button"
                            className="button secondary"
                            onClick={() => void change(user, "role", { role: draft }, "Kunde inte ändra användarrollen.")}
                            disabled={isSelf || !editable || busy || draft === user.role}
                          >
                            Spara roll
                          </button>
                          <button
                            type="button"
                            className={`button ${user.is_active ? "danger" : "secondary"}`}
                            onClick={() => void change(user, "status", { is_active: !user.is_active }, "Kunde inte ändra kontostatus.")}
                            disabled={isSelf || busy || (companyRoles !== null && !companyRoles.includes(user.role))}
                          >
                            {user.is_active ? "Inaktivera" : "Aktivera"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default UsersPage;
