import { useState } from "react";
import { formatQuantity, parseQuantity, quantityProblem } from "../shared/quantities";
import type { JobLine } from "../shared/jobTypes";

type Props = {
  line: JobLine;
  busy: boolean;
  // The new total amount on the order.
  onSave: (total: number) => void;
};

// The amount of a part sold in decimals (litres, metres) on a work order.
// The technician types the new total; the difference is taken from stock
// or returned to it.
function LineAmount({ line, busy, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const unitInfo = { unit: line.unit, whole_units: false };
  const total = parseQuantity(text, unitInfo, true);

  if (!editing) {
    return (
      <>
        <span>{formatQuantity(line.quantity, line.unit)}</span>
        <button
          type="button"
          className="button ghost small"
          disabled={busy}
          onClick={() => {
            setText(String(line.quantity).replace(".", ","));
            setEditing(true);
          }}
        >
          Ändra
        </button>
      </>
    );
  }

  return (
    <form
      className="part-amount-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (total === null) return;
        setEditing(false);
        onSave(total);
      }}
    >
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        inputMode="decimal"
        autoFocus
        aria-label={`Ny mängd ${line.name} i ${line.unit}`}
        title={quantityProblem(text, unitInfo, true) || undefined}
      />
      <span>{line.unit}</span>
      <button type="submit" className="button primary small" disabled={busy || total === null}>
        Spara
      </button>
      <button type="button" className="button ghost small" onClick={() => setEditing(false)}>
        Avbryt
      </button>
    </form>
  );
}

export default LineAmount;
