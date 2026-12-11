import { useEffect, useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import { roleLabel, type UserRole } from "../shared/roles";
import { formatDateTime, personName } from "../shared/utils";
import ContactRequests from "./ContactRequests";
import {
  KIND_SHORT,
  STATUS_LABELS,
  describeBrowser,
  feedbackImagePath,
  feedbackListPath,
  type Feedback,
  type FeedbackStatus,
} from "../feedback/feedback";

const FILTERS: [FeedbackStatus | null, string][] = [
  ["new", "Nya"],
  ["done", "Åtgärdade"],
  [null, "Alla"],
];

// The picture, fetched with the session (it is not public).
function FeedbackImage({ id, onOpen }: { id: string; onOpen: (url: string) => void }) {
  const { request } = useApiClient();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    (request(feedbackImagePath(id)) as Promise<Blob>).then(
      (blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [request, id]);
  if (failed) return <span className="muted">Bilden kunde inte visas</span>;
  if (!url) return <span className="photo-loading feedback-thumb" aria-label="Hämtar bilden" />;
  return (
    <button type="button" className="feedback-thumb-button" onClick={() => onOpen(url)}>
      <img src={url} alt="Bifogad bild" className="feedback-thumb" />
    </button>
  );
}

function FeedbackItem({ item, showCompany, onChanged }: { item: Feedback; showCompany: boolean; onChanged: () => void }) {
  const { request } = useApiClient();
  const [note, setNote] = useState(item.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [large, setLarge] = useState<string | null>(null);

  async function save(status: FeedbackStatus) {
    setBusy(true);
    setError("");
    try {
      await request(`/feedback/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status, note: note.trim() || null }),
      });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Det gick inte att spara.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="card feedback-item">
      <div className="feedback-item-head">
        <span className={`status-pill ${item.status === "done" ? "success" : "info"}`}>{STATUS_LABELS[item.status]}</span>
        <strong>{KIND_SHORT[item.kind]}</strong>
        <span className="muted">
          {personName(item.user_email)} ({roleLabel(item.role as UserRole)})
          {showCompany && item.tenant_name ? `, ${item.tenant_name}` : ""} · {formatDateTime(item.created_at)}
        </span>
      </div>
      <p className="feedback-message">{item.message}</p>
      {item.has_image && <FeedbackImage id={item.id} onOpen={setLarge} />}
      <p className="feedback-context muted">
        Sida {item.page ?? "–"} · version {item.app_version ?? "–"} · {describeBrowser(item.user_agent)}
        {item.screen ? ` · skärm ${item.screen}` : ""}
      </p>
      <label className="field">
        <span>Svar till {personName(item.user_email)} (valfritt)</span>
        <input value={note} maxLength={2000} placeholder="T.ex. Rättat, syns efter uppdatering" onChange={(event) => setNote(event.target.value)} />
      </label>
      {error && <div className="notice error">{error}</div>}
      <div className="feedback-actions">
        {item.status === "new" ? (
          <button type="button" className="button primary small" disabled={busy} onClick={() => void save("done")}>
            Markera åtgärdad
          </button>
        ) : (
          <>
            {note.trim() !== (item.note ?? "") && (
              <button type="button" className="button primary small" disabled={busy} onClick={() => void save("done")}>
                Spara svaret
              </button>
            )}
            <button type="button" className="button secondary small" disabled={busy} onClick={() => void save("new")}>
              Öppna igen
            </button>
          </>
        )}
        {item.handled_at && <span className="muted">Åtgärdad {formatDateTime(item.handled_at)}</span>}
      </div>
      {large && (
        <div className="feedback-viewer" role="dialog" aria-modal="true" aria-label="Bifogad bild" onClick={() => setLarge(null)}>
          <img src={large} alt="Bifogad bild" />
        </div>
      )}
    </li>
  );
}

// Administrators: what users have sent with "Rapportera ett problem". The
// company's administrator sees their own company; the platform
// administrator every company.
function FeedbackPage({ role }: { role: UserRole }) {
  const [filter, setFilter] = useState<FeedbackStatus | null>("new");
  const query = useApiQuery<Feedback[]>(feedbackListPath(filter));
  const items = query.data ?? [];
  const platform = role === "platform_admin";

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <h1>Rapporterade problem</h1>
          <p>Fel, förslag och frågor som användarna skickat med Rapportera ett problem.</p>
        </div>
      </div>

      <div className="segmented" role="tablist" aria-label="Visa">
        {FILTERS.map(([status, label]) => (
          <button key={label} type="button" role="tab" aria-selected={filter === status} onClick={() => setFilter(status)}>
            {label}
          </button>
        ))}
      </div>

      {query.error != null && <div className="notice error">{query.error instanceof Error ? query.error.message : "Feedbacken kunde inte hämtas."}</div>}
      {query.loading && <p className="muted">Hämtar...</p>}
      {!query.loading && query.error == null && items.length === 0 && (
        <p className="muted">{filter === "new" ? "Inget nytt. Allt är åtgärdat." : "Ingen feedback ännu."}</p>
      )}

      {platform && <ContactRequests />}

      <ul className="feedback-list">
        {items.map((item) => (
          <FeedbackItem key={`${item.id}:${item.status}:${item.note ?? ""}`} item={item} showCompany={platform} onChanged={query.reload} />
        ))}
      </ul>
    </div>
  );
}

export default FeedbackPage;
