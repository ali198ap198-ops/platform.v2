import { useState, type FormEvent } from "react";
import type { Part, StockCountUnknown, StockCountUnknownResolve, WorkshopUser } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import PartPicker from "./PartPicker";
import { formatNumber } from "../shared/quantities";
import { trackingOf } from "../shared/lots";

type Props = {
  unknowns: StockCountUnknown[];
  parts: Part[];
  currentUser: WorkshopUser;
  /** May link or dismiss (COUNT_STOCK, count open). */
  canResolve: boolean;
  hideStock: boolean;
  busy: boolean;
  onResolve: (unknownId: string, data: StockCountUnknownResolve) => Promise<void>;
};

/** Goods found that are not in the article register, and what became of
 * them. */
function StockCountUnknowns({ unknowns, parts, currentUser, canResolve, hideStock, busy, onResolve }: Props) {
  const userDirectory = useUserDirectory();
  const [openId, setOpenId] = useState<string | null>(null);
  if (unknowns.length === 0) return null;

  return (
    <div className="users-list-section workshop-detail">
      <h2>Okända varor ({unknowns.length})</h2>
      <ul className="count-unknowns">
        {unknowns.map((unknown) => (
          <li key={unknown.id} className={unknown.resolution ? "resolved" : ""}>
            <div>
              <strong>{unknown.description}</strong>
              {unknown.code && <span className="part-picker-hint"> Kod {unknown.code}</span>}
              <div className="part-picker-hint">
                Antal {formatNumber(unknown.quantity)} på {unknown.location_code}, registrerad av{" "}
                {userLabel(unknown.user_id, currentUser, userDirectory)} {formatDateTime(unknown.created_at)}
              </div>
              {unknown.resolution && (
                <div className="part-picker-hint">
                  {unknown.resolution === "linked" ? "Kopplad till en artikel" : "Avfärdad"} av{" "}
                  {userLabel(unknown.resolved_by, currentUser, userDirectory)}
                  {unknown.resolution_comment ? `: ${unknown.resolution_comment}` : ""}
                </div>
              )}
            </div>
            {!unknown.resolution && canResolve && openId !== unknown.id && (
              <button type="button" onClick={() => setOpenId(unknown.id)} disabled={busy}>
                Hantera
              </button>
            )}
            {!unknown.resolution && !canResolve && <span className="count-badge warn">Ej hanterad</span>}
            {openId === unknown.id && !unknown.resolution && (
              <ResolveForm
                unknown={unknown}
                parts={parts}
                hideStock={hideStock}
                busy={busy}
                onCancel={() => setOpenId(null)}
                onResolve={async (data) => {
                  await onResolve(unknown.id, data);
                  setOpenId(null);
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

type ResolveProps = {
  unknown: StockCountUnknown;
  parts: Part[];
  hideStock: boolean;
  busy: boolean;
  onCancel: () => void;
  onResolve: (data: StockCountUnknownResolve) => Promise<void>;
};

function ResolveForm({ unknown, parts, hideStock, busy, onCancel, onResolve }: ResolveProps) {
  const [part, setPart] = useState<Part | null>(null);
  const [lotNumber, setLotNumber] = useState("");
  const [bestBefore, setBestBefore] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const tracking = trackingOf(part);
  const lotMissing = tracking !== "none" && lotNumber.trim() === "";

  async function resolve(data: StockCountUnknownResolve) {
    setError("");
    try {
      await onResolve({ ...data, comment: comment.trim() || null });
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte hantera varan."));
    }
  }

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!part || lotMissing || busy) return;
    void resolve({
      resolution: "linked",
      part_id: part.id,
      lot_number: tracking === "none" ? null : lotNumber.trim(),
      best_before: tracking === "none" || !bestBefore ? null : bestBefore,
    });
  }

  return (
    <form className="count-subform" onSubmit={link}>
      <p className="part-picker-hint">
        Koppla till en artikel: {formatNumber(unknown.quantity)} räknas då på artikeln på {unknown.location_code}.
      </p>
      <div className="user-form-grid">
        <div className="workshop-field">
          <span>Artikel</span>
          <PartPicker parts={parts} selectedPart={part} onSelect={setPart} hideStock={hideStock} disabled={busy} />
        </div>
        {part && tracking !== "none" && (
          <label>
            {tracking === "serial" ? "Serienummer" : "Batchnummer"}
            <input
              className="user-role-select"
              value={lotNumber}
              maxLength={100}
              onChange={(event) => setLotNumber(event.target.value)}
              disabled={busy}
              required
            />
          </label>
        )}
        {part && tracking !== "none" && part.tracks_best_before && (
          <label>
            Bäst före (för en ny batch)
            <input
              className="user-role-select"
              type="date"
              value={bestBefore}
              onChange={(event) => setBestBefore(event.target.value)}
              disabled={busy}
            />
          </label>
        )}
        <label>
          Kommentar (valfri)
          <input
            className="user-role-select"
            value={comment}
            maxLength={2000}
            onChange={(event) => setComment(event.target.value)}
            disabled={busy}
          />
        </label>
      </div>
      {error && <div className="document-error workshop-form-message">{error}</div>}
      <div className="user-row-actions">
        <button type="submit" className="user-enable-button" disabled={busy || !part || lotMissing}>
          Koppla till artikel
        </button>
        <button
          type="button"
          className="user-disable-button"
          onClick={() => void resolve({ resolution: "dismissed" })}
          disabled={busy}
        >
          Avfärda
        </button>
        <button type="button" onClick={onCancel} disabled={busy}>
          Avbryt
        </button>
      </div>
    </form>
  );
}

export default StockCountUnknowns;
