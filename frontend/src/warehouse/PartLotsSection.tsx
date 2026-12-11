import { useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Part, PartTrackingChange, StockLocation, Tracking, WorkshopUser } from "../shared/types";
import LotTracePanel from "./LotTracePanel";
import { workshopErrorMessage } from "../shared/messages";
import {
  TRACKING_LABELS,
  expiryState,
  todayIso,
  trackingForm,
  trackingOf,
  trackingRequest,
  type TrackingForm,
} from "../shared/lots";
import { usePartLots } from "./partLots";
import { formatQuantity, roundQuantity } from "../shared/quantities";
import { locationLabel } from "../shared/locations";

export type LotActions = {
  changeTracking: (partId: string, data: PartTrackingChange) => Promise<void>;
  // Corrects a lot's best-before date (null: not known).
  updateLot: (lotId: string, bestBefore: string | null) => Promise<void>;
};

type Props = {
  part: Part;
  locationsById: Map<string, StockLocation>;
  canManage: boolean;
  actions: LotActions;
  currentUser: WorkshopUser;
};

const EXPIRY_CLASS = { expired: "danger", soon: "warn", ok: "", none: "" } as const;

/**
 * The part card's batches or serial numbers: what is in stock where, with
 * best-before dates; for parts managers, correcting a date and changing
 * how the part is traced.
 */
function PartLotsSection({ part, locationsById, canManage, actions, currentUser }: Props) {
  const tracking = trackingOf(part);
  // The lot whose history (receipt, jobs, customers) is shown.
  const [tracingId, setTracingId] = useState<string | null>(null);
  const { lots, error: loadError } = usePartLots(part);
  const [form, setForm] = useState<TrackingForm | null>(null);
  // The lot whose date is being corrected, and the date typed.
  const [editing, setEditing] = useState<{ lotId: string; date: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  // Stopping tracking with stock on hand drops the numbers from that stock
  // for good, so it needs an explicit tick, not only a click.
  const [understood, setUnderstood] = useState(false);
  const today = todayIso();
  const lotStock = roundQuantity(lots.reduce((sum, lot) => sum + lot.quantity, 0));
  const place = (id: string, code: string) => {
    const location = locationsById.get(id);
    return location ? locationLabel(location) : code;
  };

  async function run(action: () => Promise<void>, done: string, failed: string) {
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await action();
      setSuccess(done);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, failed));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || saving) return;
    const lot = lots.find((item) => item.id === editing.lotId);
    const saved = await run(
      () => actions.updateLot(editing.lotId, editing.date || null),
      `Bäst före för ${lot?.number ?? "batchen"} är ändrat.`,
      "Kunde inte ändra datumet.",
    );
    if (saved) setEditing(null);
  }

  const change = form ? trackingRequest(part, form, lotStock) : null;

  async function saveTracking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || !change?.request || saving) return;
    const request = change.request;
    const saved = await run(
      () => actions.changeTracking(part.id, request),
      request.tracking === "none"
        ? "Artikeln spåras inte längre per batch eller serienummer."
        : `Artikeln spåras nu med ${TRACKING_LABELS[request.tracking].toLowerCase()}.`,
      "Kunde inte ändra spårningen.",
    );
    if (saved) setForm(null);
  }

  function setRow(index: number, change: Partial<TrackingForm["rows"][number]>) {
    if (!form) return;
    setForm({ ...form, rows: form.rows.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  }

  const stocked = part.stock_balances.filter((balance) => balance.quantity > 0);
  const choices = (Object.keys(TRACKING_LABELS) as Tracking[]).filter((item) => item !== tracking);

  return (
    <>
      <h3>{tracking === "serial" ? "Serienummer" : tracking === "batch" ? "Batcher" : "Spårning"}</h3>
      {error && <div className="document-error workshop-form-message">{error}</div>}
      {success && <div className="workshop-success workshop-form-message">{success}</div>}

      {tracking === "none" ? (
        <p className="part-picker-hint">
          Artikeln spåras inte per batch eller serienummer.
        </p>
      ) : loadError ? (
        <div className="document-error workshop-form-message">{loadError}</div>
      ) : lots.length === 0 ? (
        <p className="part-picker-hint">
          Inga {tracking === "serial" ? "serienummer" : "batcher"} i lager.
          {part.tracks_best_before ? " Bäst före-datum krävs vid inleverans." : ""}
        </p>
      ) : (
        <form onSubmit={saveDate}>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{tracking === "serial" ? "Serienummer" : "Batch"}</th>
                  <th>Bäst före</th>
                  <th>Saldo per plats</th>
                  {canManage && <th aria-label="Åtgärder" />}
                </tr>
              </thead>
              <tbody>
                {lots.map((lot) => {
                  const state = expiryState(lot.best_before, today);
                  const isEditing = editing?.lotId === lot.id;
                  return (
                    <tr key={lot.id}>
                      <td className="part-number-cell">
                        <button
                          type="button"
                          className="link-button"
                          title="Visa var numret kom ifrån och vart det har gått"
                          aria-expanded={tracingId === lot.id}
                          onClick={() => setTracingId(tracingId === lot.id ? null : lot.id)}
                        >
                          <strong>{lot.number}</strong>
                        </button>
                      </td>
                      <td>
                        {isEditing ? (
                          <input
                            type="date"
                            className="panel-select"
                            aria-label={`Bäst före för ${lot.number}`}
                            value={editing.date}
                            onChange={(event) => setEditing({ lotId: lot.id, date: event.target.value })}
                            disabled={saving}
                          />
                        ) : lot.best_before ? (
                          <span className={`part-number-badge ${EXPIRY_CLASS[state]}`}>
                            {state === "expired" ? `Utgånget ${lot.best_before}` : lot.best_before}
                          </span>
                        ) : (
                          "–"
                        )}
                      </td>
                      <td>
                        <ul className="part-balances">
                          {lot.balances.map((balance) => (
                            <li key={balance.location_id}>
                              <span>{place(balance.location_id, balance.location_code)}</span>
                              <span className={balance.quantity < 0 ? "workshop-diff negative" : ""}>
                                {formatQuantity(balance.quantity, part.unit)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </td>
                      {canManage && (
                        <td>
                          <div className="row-actions">
                            {isEditing ? (
                              <>
                                <button type="submit" disabled={saving}>
                                  Spara
                                </button>
                                <button type="button" disabled={saving} onClick={() => setEditing(null)}>
                                  Avbryt
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                  setEditing({ lotId: lot.id, date: lot.best_before ?? "" });
                                  setSuccess("");
                                }}
                              >
                                Rätta datum
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {tracingId && (
            <LotTracePanel
              key={tracingId}
              lotId={tracingId}
              unit={part.unit}
              currentUser={currentUser}
              onClose={() => setTracingId(null)}
            />
          )}
          {lots.some((lot) => expiryState(lot.best_before, today) === "expired") && (
            <p className="workshop-warning workshop-form-message">
              Utgångna batcher tas inte automatiskt vid uttag. Kassera dem med en inventering, eller välj dem
              uttryckligen.
            </p>
          )}
        </form>
      )}

      {canManage && !form && (
        <div className="row-actions">
          {choices.map((item) => (
            <button
              key={item}
              type="button"
              disabled={saving}
              onClick={() => {
                setForm(trackingForm(part, item));
                setUnderstood(false);
                setSuccess("");
                setError("");
              }}
            >
              {item === "none" ? "Sluta spåra" : `Spåra med ${TRACKING_LABELS[item].toLowerCase()}`}
            </button>
          ))}
        </div>
      )}

      {canManage && form && (
        <form className="part-card-form" onSubmit={saveTracking}>
          <h4>
            {form.tracking === "none"
              ? "Sluta spåra per batch eller serienummer"
              : `Spåra med ${TRACKING_LABELS[form.tracking].toLowerCase()}`}
          </h4>
          {form.tracking === "none" ? (
            <>
              <p className="part-picker-hint">
                Saldot finns kvar per plats men utan {tracking === "serial" ? "serienummer" : "batchnummer"}. Historiken
                behålls.
              </p>
              {stocked.length > 0 && (
                <label className="checkbox-label workshop-warning">
                  <input
                    type="checkbox"
                    checked={understood}
                    onChange={(event) => setUnderstood(event.target.checked)}
                    disabled={saving}
                  />
                  Jag förstår att det som finns i lager inte längre går att spåra per{" "}
                  {tracking === "serial" ? "serienummer" : "batch"}, till exempel vid en reklamation eller återkallelse.
                </label>
              )}
            </>
          ) : tracking !== "none" ? (
            <p className="part-picker-hint">
              Byte mellan batch- och serienummer går bara när artikeln inte har något saldo i{" "}
              {tracking === "serial" ? "serienummer" : "batcher"}.
            </p>
          ) : stocked.length === 0 ? (
            <p className="part-picker-hint">Artikeln har inget saldo. Nästa inleverans anger numren.</p>
          ) : (
            <p className="part-picker-hint">
              Ange vilka {form.tracking === "serial" ? "serienummer" : "batcher"} saldot består av på varje plats.
            </p>
          )}

          {form.tracking !== "none" && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={form.bestBefore}
                onChange={(event) => setForm({ ...form, bestBefore: event.target.checked })}
                disabled={saving}
              />
              Bäst före-datum krävs vid inleverans
            </label>
          )}

          {tracking === "none" && form.tracking === "batch" && stocked.length > 0 && (
            <div className="lot-rows">
              {form.rows.map((row, index) => (
                <div className="lot-row" key={index}>
                  <select
                    className="panel-select"
                    aria-label="Plats"
                    value={row.locationId}
                    onChange={(event) => setRow(index, { locationId: event.target.value })}
                    disabled={saving}
                  >
                    {stocked.map((balance) => (
                      <option key={balance.location_id} value={balance.location_id}>
                        {place(balance.location_id, balance.location_code)} ({formatQuantity(balance.quantity, part.unit)})
                      </option>
                    ))}
                  </select>
                  <input
                    className="panel-select"
                    aria-label="Batchnummer"
                    placeholder="Batchnummer"
                    maxLength={100}
                    value={row.number}
                    onChange={(event) => setRow(index, { number: event.target.value })}
                    disabled={saving}
                  />
                  <input
                    className="panel-select workshop-quantity"
                    aria-label={`Antal (${part.unit})`}
                    inputMode="decimal"
                    value={row.quantity}
                    onChange={(event) => setRow(index, { quantity: event.target.value })}
                    disabled={saving}
                  />
                  <input
                    type="date"
                    className="panel-select"
                    aria-label="Bäst före"
                    value={row.bestBefore}
                    onChange={(event) => setRow(index, { bestBefore: event.target.value })}
                    disabled={saving}
                  />
                  <button
                    type="button"
                    aria-label="Ta bort raden"
                    disabled={saving || form.rows.length === 1}
                    onClick={() => setForm({ ...form, rows: form.rows.filter((_, at) => at !== index) })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="part-card-button"
                disabled={saving}
                onClick={() =>
                  setForm({
                    ...form,
                    rows: [...form.rows, { locationId: stocked[0]?.location_id ?? "", number: "", quantity: "", bestBefore: "" }],
                  })
                }
              >
                <Plus size={15} /> Lägg till batch
              </button>
            </div>
          )}

          {tracking === "none" && form.tracking === "serial" && stocked.length > 0 && (
            <div className="panel-form-grid">
              {stocked.map((balance) => (
                <label key={balance.location_id}>
                  {place(balance.location_id, balance.location_code)}: {formatQuantity(balance.quantity, part.unit)}
                  <textarea
                    className="panel-select lot-serials"
                    rows={Math.min(6, Math.max(2, balance.quantity))}
                    placeholder="Ett serienummer per rad"
                    value={form.serials[balance.location_id] ?? ""}
                    onChange={(event) =>
                      setForm({ ...form, serials: { ...form.serials, [balance.location_id]: event.target.value } })
                    }
                    disabled={saving}
                  />
                </label>
              ))}
              {form.bestBefore && (
                <label>
                  Bäst före
                  <input
                    type="date"
                    className="panel-select"
                    value={form.serialBestBefore}
                    onChange={(event) => setForm({ ...form, serialBestBefore: event.target.value })}
                    disabled={saving}
                  />
                </label>
              )}
            </div>
          )}

          {change?.problem && <div className="workshop-warning workshop-form-message">{change.problem}</div>}
          <div className="row-actions">
            <button
              className="panel-primary-button"
              type="submit"
              disabled={saving || !change?.request || (form.tracking === "none" && stocked.length > 0 && !understood)}
            >
              {saving ? "Sparar..." : "Ändra spårning"}
            </button>
            <button type="button" disabled={saving} onClick={() => setForm(null)}>
              Avbryt
            </button>
          </div>
        </form>
      )}
    </>
  );
}

export default PartLotsSection;
