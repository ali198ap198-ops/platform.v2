import { useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import type { StockPart } from "../shared/jobTypes";
import type { PlannedPart } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatQuantity, parseQuantity } from "../shared/quantities";

type Props = {
  jobId: string;
  parts: StockPart[];
  // The office plans; others only see the list.
  mayEdit: boolean;
};

/**
 * Planerat material: what the office expects the job to need. The
 * warehouse picks it into the technician's van ("Plocklista"); what is
 * used is still taken on the job as usual.
 */
function PlannedParts({ jobId, parts, mayEdit }: Props) {
  const client = useApiClient();
  const path = `/workshop/work-orders/${jobId}/planned-parts`;
  const query = useApiQuery<PlannedPart[]>(path);
  const [text, setText] = useState("");
  const [amount, setAmount] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lines = query.data ?? [];

  const typed = text.trim().toUpperCase();
  const match = parts.find(
    (part) => part.article_number.toUpperCase() === typed || `${part.article_number} ${part.name}`.toUpperCase() === typed,
  );
  const quantity = match ? parseQuantity(amount, match, false) : null;

  async function save(next: { part_id: string; quantity: number }[]) {
    setBusy(true);
    setError("");
    try {
      await client.request(path, { method: "PUT", body: JSON.stringify({ lines: next }) });
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara planerat material."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const current = lines.map((line) => ({ part_id: line.part_id, quantity: line.quantity }));

  async function add() {
    if (!match || quantity === null) return;
    const next = current.some((line) => line.part_id === match.id)
      ? current.map((line) => (line.part_id === match.id ? { ...line, quantity: line.quantity + quantity } : line))
      : [...current, { part_id: match.id, quantity }];
    if (await save(next)) {
      setText("");
      setAmount("1");
    }
  }

  if (!mayEdit && lines.length === 0) return null;

  return (
    <details className="order-edit planned-parts" open={lines.length > 0 || undefined}>
      <summary>Planerat material{lines.length ? ` (${lines.length})` : ""}</summary>
      {query.error ? (
        <p className="job-error">{workshopErrorMessage(query.error, "Kunde inte hämta planerat material.")}</p>
      ) : (
        <>
          {lines.length > 0 && (
            <ul className="planned-list">
              {lines.map((line) => (
                <li key={line.part_id}>
                  <span>
                    <strong>{line.article_number}</strong> {line.name}
                  </span>
                  <span>
                    {formatQuantity(line.quantity, line.unit)}
                    {line.on_job > 0 && ` · ${formatQuantity(line.on_job, line.unit)} på jobbet`}
                  </span>
                  {mayEdit && (
                    <button
                      type="button"
                      className="link-button"
                      disabled={busy}
                      onClick={() => void save(current.filter((item) => item.part_id !== line.part_id))}
                    >
                      Ta bort
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {mayEdit && (
            <div className="job-row planned-add">
              <input
                list={`planned-parts-${jobId}`}
                value={text}
                placeholder="Artikelnummer"
                aria-label="Artikel att planera"
                onChange={(event) => setText(event.target.value)}
              />
              <datalist id={`planned-parts-${jobId}`}>
                {parts.map((part) => (
                  <option key={part.id} value={part.article_number}>
                    {part.name}
                  </option>
                ))}
              </datalist>
              <input
                className="planned-amount"
                inputMode="decimal"
                value={amount}
                aria-label="Antal"
                onChange={(event) => setAmount(event.target.value)}
              />
              <button type="button" className="button" disabled={busy || !match || quantity === null} onClick={() => void add()}>
                Lägg till
              </button>
            </div>
          )}
          {mayEdit && text.trim() && !match && <p className="job-hint">Skriv ett artikelnummer från listan.</p>}
          {error && <p className="job-error">{error}</p>}
        </>
      )}
    </details>
  );
}

export default PlannedParts;
