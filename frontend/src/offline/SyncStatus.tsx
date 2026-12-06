import { useState } from "react";
import { AlertTriangle, CloudOff, RefreshCw } from "lucide-react";
import { useApiQuery } from "../api/query";
import type { Job } from "../shared/jobTypes";
import { translateBackendMessage } from "../shared/messages";
import { formatDateTime } from "../shared/utils";
import { useOffline, useOfflineStore } from "./OfflineContext";
import { entryLabel, type QueueEntry } from "./queue";

// The order number a waiting change belongs to, from the job list the
// phone has; a stock count is named as such.
function targetName(entry: QueueEntry, jobs: Job[] | undefined): string {
  if (entry.kind === "count") return "Inventering";
  const job = jobs?.find((each) => each.id === entry.target);
  return job ? `Order ${job.order_number}` : "Arbetsorder";
}

/** In the top bar: offline, how many changes wait, and those the server
 * refused. A tap shows the list; refused changes can be sent again or
 * removed there. Nothing is shown while online with nothing waiting. */
function SyncStatus() {
  const store = useOfflineStore();
  const { online, entries, syncing } = useOffline();
  const [open, setOpen] = useState(false);
  // The order numbers for the list; without a connection the copy kept on
  // the phone.
  const jobs = useApiQuery<Job[]>(open ? "/workshop/work-orders" : null).data;
  if (!store) return null;

  const failed = entries.filter((entry) => entry.state === "failed");
  const waiting = entries.length - failed.length;
  if (online && entries.length === 0) return null;

  const summary = [!online ? "Offline" : null, waiting > 0 ? `${waiting} väntar` : null, failed.length > 0 ? `${failed.length} ej sparade` : null]
    .filter(Boolean)
    .join(" · ");
  const Icon = failed.length > 0 ? AlertTriangle : !online ? CloudOff : RefreshCw;

  return (
    <div className="sync-status">
      <button
        type="button"
        className={`sync-button${failed.length > 0 ? " failed" : !online ? " offline" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon size={18} aria-hidden="true" className={syncing ? "spinner" : undefined} />
        <span>{summary}</span>
      </button>
      {open && (
        <div className="sync-panel" role="dialog" aria-label="Ändringar på enheten">
          <p className="sync-panel-lead">
            {online
              ? "Ändringarna skickas nu. De sparas på enheten tills servern har tagit emot dem."
              : "Ingen anslutning. Ändringarna sparas på enheten och skickas när du har täckning."}
          </p>
          {entries.length === 0 ? (
            <p className="muted">Inget väntar.</p>
          ) : (
            <ul className="sync-list">
              {entries.map((entry) => (
                <li key={entry.id} className={entry.state}>
                  <div>
                    <strong>{entryLabel(entry)}</strong> <span className="muted">· {targetName(entry, jobs)}</span>
                    <div className="muted">{formatDateTime(new Date(entry.createdAt).toISOString())}</div>
                    {entry.state === "failed" && (
                      <div className="notice error">{translateBackendMessage(entry.error ?? "Servern tog inte emot ändringen.")}</div>
                    )}
                  </div>
                  {entry.state === "failed" && (
                    <div className="actions">
                      <button type="button" className="button secondary small" onClick={() => void store.retry(entry.id)}>
                        Försök igen
                      </button>
                      <button type="button" className="button danger small" onClick={() => void store.discard(entry.id)}>
                        Ta bort
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            <button type="button" className="button primary" disabled={!online || syncing || waiting === 0} onClick={() => void store.sync()}>
              {syncing ? "Skickar..." : "Skicka nu"}
            </button>
            <button type="button" className="button ghost" onClick={() => setOpen(false)}>
              Stäng
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default SyncStatus;
