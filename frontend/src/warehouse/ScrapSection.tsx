import { useState, type FormEvent } from "react";
import type { Part, ReconciliationCreate, StockLocation } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatQuantity, parseQuantity } from "../shared/quantities";
import { locationLabel } from "../shared/locations";
import { trackingOf } from "../shared/lots";
import { usePartLots } from "./partLots";
import { SCRAP_REASONS, scrapRequest } from "./scrap";

type Props = {
  part: Part;
  locationsById: Map<string, StockLocation>;
  onScrap: (data: ReconciliationCreate) => Promise<void>;
};

/**
 * Kassera: write off damaged or expired goods. It becomes an adjustment
 * in Avstämning that someone else approves, so stock only changes once
 * approved and the reason is kept.
 */
function ScrapSection({ part, locationsById, onScrap }: Props) {
  const tracked = trackingOf(part) !== "none";
  const { lots } = usePartLots(tracked ? part : null);
  // "<location id>" or "<location id>|<lot number>"
  const [where, setWhere] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState<string>(SCRAP_REASONS[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const options = tracked
    ? lots.flatMap((lot) =>
        lot.balances
          .filter((balance) => balance.quantity > 0)
          .map((balance) => ({
            key: `${balance.location_id}|${lot.number}`,
            label: `${balance.location_code} · ${lot.number}${lot.best_before ? ` (bäst före ${lot.best_before})` : ""}`,
            quantity: balance.quantity,
            location_id: balance.location_id,
            lot_number: lot.number,
          })),
      )
    : part.stock_balances
        .filter((balance) => balance.quantity > 0)
        .map((balance) => {
          const location = locationsById.get(balance.location_id);
          return {
            key: balance.location_id,
            label: location ? locationLabel(location) : balance.location_code,
            quantity: balance.quantity,
            location_id: balance.location_id,
            lot_number: null as string | null,
          };
        });
  const chosen = options.find((option) => option.key === where) ?? options[0];
  const quantity = parseQuantity(amount, part, false);
  const request =
    chosen && quantity !== null
      ? scrapRequest(part.id, chosen.quantity, quantity, reason, note, { location_id: chosen.location_id, lot_number: chosen.lot_number })
      : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!request) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await onScrap(request);
      setDone("Skickat för godkännande under Avstämning. Saldot ändras när någon annan har godkänt.");
      setAmount("");
      setNote("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte kassera."));
    } finally {
      setBusy(false);
    }
  }

  if (options.length === 0) return null;

  return (
    <details className="scrap-section">
      <summary>Kassera</summary>
      <form className="part-card-form" onSubmit={submit}>
        <p className="part-picker-hint">
          Skriv av skadat eller utgånget material. Det blir en avstämning som någon annan godkänner, med orsaken sparad.
        </p>
        <div className="panel-form-grid">
          <label>
            Var
            <select className="panel-select" value={chosen?.key ?? ""} onChange={(event) => setWhere(event.target.value)}>
              {options.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label} – {formatQuantity(option.quantity, part.unit)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Antal ({part.unit})
            <input className="panel-select" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </label>
          <label>
            Orsak
            <select className="panel-select" value={reason} onChange={(event) => setReason(event.target.value)}>
              {SCRAP_REASONS.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Kommentar
            <input className="panel-select" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
          </label>
        </div>
        {amount.trim() !== "" && !request && (
          <div className="workshop-warning">Ange ett antal som finns på platsen.</div>
        )}
        {error && <div className="notice error">{error}</div>}
        {done && <div className="workshop-success">{done}</div>}
        <button type="submit" className="button danger" disabled={busy || !request}>
          {busy ? "Skickar..." : "Kassera"}
        </button>
      </form>
    </details>
  );
}

export default ScrapSection;
