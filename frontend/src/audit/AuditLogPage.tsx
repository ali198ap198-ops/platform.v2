import { useEffect, useState } from "react";

import type { ApiRequest } from "../workshop/types";
import { formatDateTime } from "../workshop/utils";
import {
  AUDIT_FILTERS,
  PAGE_SIZE,
  auditLogPath,
  describeActor,
  describeEntry,
  type AuditEntry,
} from "./auditLog";

type Props = {
  apiRequest: ApiRequest;
};

// What has been fetched for one filter and one press of "Uppdatera".
type Loaded = {
  key: string;
  entries: AuditEntry[];
  hasMore: boolean;
  error: string;
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Ändringsloggen kunde inte hämtas.";
}

// Administrators only: the menu shows the page to roles that manage users,
// and GET /audit-log answers 403 to everyone else.
function AuditLogPage({ apiRequest }: Props) {
  const [filter, setFilter] = useState<number | null>(null);
  const [reloads, setReloads] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const actions = filter === null ? null : (AUDIT_FILTERS[filter]?.actions ?? null);
  const key = `${filter ?? "all"}:${reloads}`;
  const current = loaded?.key === key ? loaded : null;
  const loading = current === null || loadingOlder;
  const entries = current?.entries ?? [];
  const error = current?.error ?? "";

  useEffect(() => {
    let cancelled = false;
    (apiRequest(auditLogPath(actions, null)) as Promise<AuditEntry[]>).then(
      (page) => {
        if (!cancelled) {
          setLoaded({ key, entries: page, hasMore: page.length === PAGE_SIZE, error: "" });
        }
      },
      (err: unknown) => {
        if (!cancelled) setLoaded({ key, entries: [], hasMore: false, error: errorText(err) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest, actions, key]);

  async function loadOlder() {
    const oldest = entries.at(-1);
    if (!current || !oldest) return;
    setLoadingOlder(true);
    try {
      const before = oldest.created_at;
      const page = (await apiRequest(auditLogPath(actions, before))) as AuditEntry[];
      setLoaded({
        ...current,
        entries: [...current.entries, ...page],
        hasMore: page.length === PAGE_SIZE,
      });
    } catch (err) {
      setLoaded({ ...current, error: errorText(err) });
    } finally {
      setLoadingOlder(false);
    }
  }

  return (
    <div className="users-page">
      <div className="users-heading">
        <div>
          <h1>Ändringslogg</h1>
          <p>
            Vem som ändrade användare, roller, lösenord, priser, timmar, fakturering och
            godkända räkningar, och när. Loggen kan inte ändras i efterhand.
          </p>
        </div>
        <button
          className="refresh-documents"
          onClick={() => setReloads((count) => count + 1)}
          disabled={loading}
        >
          {loading ? "Hämtar..." : "Uppdatera"}
        </button>
      </div>

      <label className="audit-filter">
        Visa
        <select
          value={filter === null ? "" : String(filter)}
          onChange={(event) =>
            setFilter(event.target.value === "" ? null : Number(event.target.value))
          }
        >
          <option value="">Allt</option>
          {AUDIT_FILTERS.map((option, index) => (
            <option key={option.label} value={index}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {error && <div className="document-error">{error}</div>}

      {!error && !loading && entries.length === 0 && <p>Inga ändringar ännu.</p>}

      {entries.length > 0 && (
        <div className="users-table-wrap">
          <table className="users-table">
            <thead>
              <tr>
                <th>När</th>
                <th>Vem</th>
                <th>Vad</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatDateTime(entry.created_at)}</td>
                  <td>{describeActor(entry)}</td>
                  <td>{describeEntry(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {current?.hasMore && (
        <button className="refresh-documents" onClick={() => void loadOlder()} disabled={loading}>
          Visa äldre
        </button>
      )}
    </div>
  );
}

export default AuditLogPage;
