import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { userLabel, type UserDirectory } from "../shared/utils";
import type { WorkshopUser } from "../shared/types";
import {
  CHARGE_KINDS,
  CHARGE_LABELS,
  CHARGE_UNITS,
  formatCharge,
  formatMoney,
  parseChargeQuantity,
} from "../shared/jobLogic";
import type { ChargeKind, JobCharge } from "../shared/jobTypes";

type Props = {
  charges: JobCharge[];
  // Rows added on the phone that the server has not got yet.
  pendingIds?: Set<string>;
  mayAdd: boolean;
  // The office removes anyone's row; others their own.
  mayRemoveAny: boolean;
  busy: boolean;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  onAdd: (kind: ChargeKind, quantity: number, note: string | null) => Promise<boolean>;
  onRemove: (charge: JobCharge) => void;
};

const PLACEHOLDERS: Record<ChargeKind, string> = { travel_time: "t.ex. 1,5", callout: "1", mileage: "t.ex. 84" };

// Travel time, call-outs and mileage, each its own row on the invoice basis.
function JobCharges({ charges, pendingIds, mayAdd, mayRemoveAny, busy, currentUser, directory, onAdd, onRemove }: Props) {
  const [kind, setKind] = useState<ChargeKind>("travel_time");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const parsed = parseChargeQuantity(kind, quantity);
  const problem = quantity.trim() && "problem" in parsed ? parsed.problem : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!("quantity" in parsed) || busy) return;
    if (await onAdd(kind, parsed.quantity, note.trim() || null)) {
      setQuantity("");
      setNote("");
    }
  }

  if (!mayAdd && charges.length === 0) return null;
  return (
    <section className="job-card">
      <h2>Restid och resor</h2>
      {charges.length > 0 && (
        <ul className="charges">
          {charges.map((charge) => (
            <li key={charge.id}>
              <span>
                <strong>{CHARGE_LABELS[charge.kind]}</strong> {formatCharge(charge.kind, charge.quantity)}
                {charge.note && <small className="job-muted"> · {charge.note}</small>}
                <small className="job-muted"> · {userLabel(charge.user_id, currentUser, directory)}</small>
              </span>
              <span className="charge-amount">
                {pendingIds?.has(charge.id) ? (
                  <span className="pending-tag">Väntar på täckning</span>
                ) : charge.amount !== null ? (
                  formatMoney(charge.amount)
                ) : (
                  <small className="job-muted">Pris sätts av kontoret</small>
                )}
              </span>
              {mayAdd && !pendingIds?.has(charge.id) && (mayRemoveAny || charge.user_id === currentUser.id) && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Ta bort ${CHARGE_LABELS[charge.kind].toLowerCase()} ${formatCharge(charge.kind, charge.quantity)}`}
                  disabled={busy}
                  onClick={() => onRemove(charge)}
                >
                  <Trash2 size={18} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayAdd && (
        <form className="charge-form" onSubmit={(event) => void submit(event)}>
          <div className="segmented" role="radiogroup" aria-label="Typ">
            {CHARGE_KINDS.map((option) => (
              <label key={option} className={kind === option ? "selected" : ""}>
                <input
                  type="radio"
                  name="charge-kind"
                  value={option}
                  checked={kind === option}
                  onChange={() => setKind(option)}
                />
                {CHARGE_LABELS[option]}
              </label>
            ))}
          </div>
          <div className="job-row">
            <label className="job-field grow">
              <span>Antal ({CHARGE_UNITS[kind]})</span>
              <input
                value={quantity}
                inputMode="decimal"
                placeholder={PLACEHOLDERS[kind]}
                aria-invalid={problem !== ""}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </label>
            <label className="job-field grow">
              <span>Notering (valfri)</span>
              <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} placeholder="t.ex. Enköping t/r" />
            </label>
          </div>
          {problem && <p className="job-note warn">{problem}</p>}
          <button type="submit" className="button secondary" disabled={busy || !("quantity" in parsed)}>
            Lägg till {CHARGE_LABELS[kind].toLowerCase()}
          </button>
        </form>
      )}
    </section>
  );
}

export default JobCharges;
