import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import type {
  Part,
  StockCountCreate,
  StockCountKind,
  StockCountSummary,
  StockLocation,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import LocationSelect from "./LocationSelect";
import { locationLabel } from "../shared/locations";
import { todayIso } from "../shared/lots";
import {
  COUNT_KIND_HINTS,
  COUNT_KIND_LABELS,
  COUNT_STATUS_LABELS,
  DEFAULT_ROLLING_PARTS,
  MAX_ROLLING_PARTS,
  defaultCountName,
  progressText,
} from "./stockCounts";
import StockCountView, { type StockCountActions } from "./StockCountView";

type Props = {
  counts: StockCountSummary[];
  parts: Part[];
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  currentUser: WorkshopUser;
  /** COUNT_STOCK: may start counts and count. */
  canCount: boolean;
  /** APPROVE_COUNTS: may send lines back and approve. */
  canApprove: boolean;
  actions: StockCountActions;
};

const KINDS: StockCountKind[] = ["full", "rolling", "flagged"];

// Open counts first (in review before counting), then the closed ones,
// newest first within each.
const STATUS_ORDER = { review: 0, counting: 1, approved: 2, cancelled: 3 } as const;

function StockCountsTab({
  counts,
  parts,
  locations,
  locationsById,
  currentUser,
  canCount,
  canApprove,
  actions,
}: Props) {
  const userDirectory = useUserDirectory();
  // /lager/inventering?inventering=<id> (a link from the assistant) opens it.
  const linkedCount = useSearchParams()[0].get("inventering");
  const [openId, setOpenId] = useState<string | null>(linkedCount);
  const [kind, setKind] = useState<StockCountKind>("full");
  // Empty: the default name for the kind and today.
  const [name, setName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [rollingParts, setRollingParts] = useState(String(DEFAULT_ROLLING_PARTS));
  const [blind, setBlind] = useState(false);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const partsWanted = Number(rollingParts);
  const partsValid =
    kind !== "rolling" || (Number.isInteger(partsWanted) && partsWanted >= 1 && partsWanted <= MAX_ROLLING_PARTS);
  const placeholderName = defaultCountName(kind, todayIso());

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !partsValid) return;
    setSaving(true);
    setError("");
    const payload: StockCountCreate = {
      name: name.trim() || placeholderName,
      kind,
      blind,
      location_id: locationId || null,
      parts: kind === "rolling" ? partsWanted : null,
      notes: notes.trim() || null,
    };
    try {
      const created = await actions.create(payload);
      setName("");
      setNotes("");
      setBlind(false);
      setOpenId(created.id);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte starta inventeringen."));
    } finally {
      setSaving(false);
    }
  }

  if (openId) {
    return (
      <StockCountView
        key={openId}
        countId={openId}
        parts={parts}
        locations={locations}
        locationsById={locationsById}
        currentUser={currentUser}
        canCount={canCount}
        canApprove={canApprove}
        actions={actions}
        onClose={() => setOpenId(null)}
      />
    );
  }

  const sorted = [...counts].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || Date.parse(b.created_at) - Date.parse(a.created_at),
  );
  const scopeName = (id: string | null) => {
    if (!id) return "Alla platser";
    const location = locationsById.get(id);
    return location ? locationLabel(location) : "Okänd plats";
  };

  return (
    <>
      {canCount && (
        <form className="panel-card" onSubmit={handleCreate}>
          <h2>Starta inventering</h2>
          <p className="part-picker-hint">
            Flera personer kan räkna samtidigt; allt som räknas läggs ihop per artikel och plats. Lagret ändras
            först när någon som inte har räknat godkänner inventeringen.
          </p>

          <div className="count-kinds" role="radiogroup" aria-label="Typ av inventering">
            {KINDS.map((option) => (
              <label key={option} className={`count-kind ${kind === option ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="count-kind"
                  value={option}
                  checked={kind === option}
                  onChange={() => setKind(option)}
                  disabled={saving}
                />
                <span>
                  <strong>{COUNT_KIND_LABELS[option]}</strong>
                  <span className="part-picker-hint">{COUNT_KIND_HINTS[option]}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="panel-form-grid">
            <label>
              Namn
              <input
                className="panel-select"
                value={name}
                maxLength={100}
                placeholder={placeholderName}
                onChange={(event) => setName(event.target.value)}
                disabled={saving}
              />
            </label>

            <label>
              Plats
              <LocationSelect
                locations={locations}
                value={locationId}
                onChange={setLocationId}
                emptyLabel="Alla platser"
                disabled={saving}
              />
            </label>

            {kind === "rolling" && (
              <label>
                Antal artiklar
                <input
                  className="panel-select"
                  type="number"
                  min={1}
                  max={MAX_ROLLING_PARTS}
                  step={1}
                  value={rollingParts}
                  onChange={(event) => setRollingParts(event.target.value)}
                  disabled={saving}
                  required
                />
              </label>
            )}

            <label>
              Kommentar (valfri)
              <input
                className="panel-select"
                value={notes}
                maxLength={2000}
                onChange={(event) => setNotes(event.target.value)}
                disabled={saving}
              />
            </label>
          </div>

          <label className="workshop-checkbox">
            <input
              type="checkbox"
              checked={blind}
              onChange={(event) => setBlind(event.target.checked)}
              disabled={saving}
            />
            Blindräkning: de som räknar ser inte vad systemet förväntar sig
          </label>

          {!partsValid && (
            <div className="workshop-warning workshop-form-message">
              Ange ett heltal mellan 1 och {MAX_ROLLING_PARTS}.
            </div>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}

          <button className="panel-primary-button" type="submit" disabled={saving || !partsValid}>
            {saving ? "Startar..." : "Starta inventering"}
          </button>
        </form>
      )}

      <div className="list-section workshop-detail">
        <h2>Inventeringar ({counts.length})</h2>
        {sorted.length === 0 ? (
          <p>Inga inventeringar än.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Namn</th>
                  <th>Typ</th>
                  <th>Plats</th>
                  <th>Status</th>
                  <th>Räknat</th>
                  <th>Startad</th>
                  <th>Startad av</th>
                  <th aria-label="Öppna" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((count) => (
                  <tr key={count.id}>
                    <td>
                      <strong>{count.name}</strong>
                      {count.blind && <span className="count-badge">Blind</span>}
                    </td>
                    <td>{COUNT_KIND_LABELS[count.kind]}</td>
                    <td>{scopeName(count.location_id)}</td>
                    <td>
                      <span className={`count-status ${count.status}`}>{COUNT_STATUS_LABELS[count.status]}</span>
                    </td>
                    <td>
                      {progressText(count)}
                      {count.open_unknown_count > 0 && (
                        <div className="part-picker-hint">{count.open_unknown_count} okända varor</div>
                      )}
                    </td>
                    <td>{formatDateTime(count.created_at)}</td>
                    <td>{userLabel(count.created_by, currentUser, userDirectory)}</td>
                    <td>
                      <button type="button" onClick={() => setOpenId(count.id)}>
                        {count.status === "counting" && canCount
                          ? "Räkna"
                          : count.status === "review" && canApprove
                            ? "Granska"
                            : "Visa"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export default StockCountsTab;
