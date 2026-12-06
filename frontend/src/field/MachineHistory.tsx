import type { ApiRequest, WorkshopUser } from "../shared/types";
import { userLabel, type UserDirectory } from "../shared/utils";
import { formatQuantity } from "../shared/quantities";
import { PhotoStrip } from "./JobPhotos";
import type { MachineHistoryEntry } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  history: MachineHistoryEntry[];
  currentUser: WorkshopUser;
  directory: UserDirectory;
};

// Earlier jobs on the machine, newest first: what was done and by whom,
// the parts fitted and the photos taken.
function MachineHistory({ apiRequest, history, currentUser, directory }: Props) {
  if (history.length === 0) return <p className="job-note">Inga tidigare jobb på maskinen.</p>;
  return (
    <details className="machine-history">
      <summary>Maskinhistorik ({history.length})</summary>
      <ul className="history">
        {history.map((entry) => (
          <li key={entry.work_order_id}>
            <div className="job-row spread">
              <strong>{entry.completed_at ? entry.completed_at.slice(0, 10) : "–"}</strong>
              <span className="job-muted">
                AO {entry.order_number}
                {entry.completed_by ? ` · ${userLabel(entry.completed_by, currentUser, directory)}` : ""}
              </span>
            </div>
            <div>{entry.text ?? "–"}</div>
            {entry.parts.length > 0 && (
              <ul className="history-parts">
                {entry.parts.map((part) => (
                  <li key={part.part_id}>
                    {formatQuantity(part.quantity, part.unit)} {part.name}{" "}
                    <span className="job-muted">{part.article_number}</span>
                  </li>
                ))}
              </ul>
            )}
            {entry.photos.length > 0 && <PhotoStrip apiRequest={apiRequest} photos={entry.photos} />}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default MachineHistory;
