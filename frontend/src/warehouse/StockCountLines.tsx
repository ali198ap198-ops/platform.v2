import { useState } from "react";
import type { CountReason, StockCountDetail, StockCountLine } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatNumber, formatSigned } from "../shared/quantities";
import { bestBeforeText, todayIso } from "../shared/lots";
import { COUNT_REASON_LABELS, countedBy, formatValue, hasDifference, movedSinceText } from "./stockCounts";
import { personName } from "../shared/utils";

type Props = {
  count: StockCountDetail;
  /** The counter counts blind on this device: expected stock is hidden. */
  hideExpected?: boolean;
  /** May give reasons and notes (COUNT_STOCK, count open). */
  canEdit: boolean;
  /** Lines can be picked for a recount (an approver, count in review). */
  selectable: boolean;
  selected: ReadonlySet<string>;
  onSelect: (lineId: string, picked: boolean) => void;
  onUpdate: (lineId: string, data: { reason?: CountReason | null; note?: string | null }) => Promise<void>;
  busy: boolean;
};

const REASONS = Object.keys(COUNT_REASON_LABELS) as CountReason[];
const LOT_WORD = { serial: "Serienr", batch: "Batch", none: "" } as const;

/**
 * Every line of the count: where, what, what the system expected (unless
 * hidden in a blind count), what was counted and by whom, the difference
 * in quantity and in kronor by purchase price, and the reason.
 */
function StockCountLines({ count, hideExpected = false, canEdit, selectable, selected, onSelect, onUpdate, busy }: Props) {
  const [onlyDifferences, setOnlyDifferences] = useState(false);
  const [onlyUncounted, setOnlyUncounted] = useState(false);
  const [error, setError] = useState("");
  const shows = count.shows_expected && !hideExpected;
  const today = todayIso();

  const lines = [...count.lines]
    .filter((line) => !onlyDifferences || hasDifference(line) || line.found)
    .filter((line) => !onlyUncounted || line.counted === null)
    .sort(
      (a, b) =>
        a.location_code.localeCompare(b.location_code, "sv") ||
        a.article_number.localeCompare(b.article_number, "sv") ||
        (a.lot_number ?? "").localeCompare(b.lot_number ?? "", "sv"),
    );

  async function update(line: StockCountLine, data: { reason?: CountReason | null; note?: string | null }) {
    setError("");
    try {
      await onUpdate(line.id, data);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara orsaken."));
    }
  }

  return (
    <div className="list-section workshop-detail">
      <h2>Rader ({count.lines.length})</h2>
      <div className="count-filters">
        {shows && (
          <label className="workshop-checkbox">
            <input
              type="checkbox"
              checked={onlyDifferences}
              onChange={(event) => setOnlyDifferences(event.target.checked)}
            />
            Bara avvikelser
          </label>
        )}
        <label className="workshop-checkbox">
          <input type="checkbox" checked={onlyUncounted} onChange={(event) => setOnlyUncounted(event.target.checked)} />
          Bara ej räknade
        </label>
      </div>
      {!shows && (
        <p className="part-picker-hint">
          {count.shows_expected
            ? "Förväntade saldon är dolda medan du räknar (blindräkning)."
            : "Blindräkning: förväntade saldon och differenser visas för granskaren när inventeringen har skickats."}
        </p>
      )}
      {error && <div className="document-error workshop-form-message">{error}</div>}

      {lines.length === 0 ? (
        <p>Inga rader att visa.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table count-table">
            <thead>
              <tr>
                {selectable && <th aria-label="Räkna om" />}
                <th>Plats</th>
                <th>Artikel</th>
                {shows && <th className="num">Förväntat</th>}
                <th className="num">Räknat</th>
                {shows && <th className="num">Differens</th>}
                {shows && <th className="num">Värde</th>}
                <th>Räknat av</th>
                <th>Orsak</th>
                <th>Notering</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const moved = shows ? movedSinceText(line) : "";
                const who = countedBy(line);
                return (
                  <tr key={line.id} className={line.recount ? "count-recount-row" : ""}>
                    {selectable && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Räkna om ${line.article_number}`}
                          checked={selected.has(line.id)}
                          onChange={(event) => onSelect(line.id, event.target.checked)}
                          disabled={busy}
                        />
                      </td>
                    )}
                    <td>{line.location_code}</td>
                    <td className="article-cell">
                      <strong>{line.article_number}</strong>
                      <span>{line.part_name}</span>
                      {line.lot_number && (
                        <span className="part-row-description">
                          {LOT_WORD[line.tracking]} {line.lot_number}
                          {line.lot_best_before ? `, ${bestBeforeText(line.lot_best_before, today)}` : ""}
                        </span>
                      )}
                      {line.found && <span className="count-badge">Hittad</span>}
                      {line.recount && <span className="count-badge warn">Räknas om</span>}
                      {line.round > 1 && !line.recount && (
                        <span className="part-picker-hint">Omräknad (omgång {line.round})</span>
                      )}
                    </td>
                    {shows && (
                      <td className="num">{line.expected === null ? "–" : formatNumber(line.expected)}</td>
                    )}
                    <td className="num">{line.counted === null ? "–" : formatNumber(line.counted)}</td>
                    {shows && (
                      <td
                        className={
                          line.difference === null || line.difference === 0
                            ? "num workshop-diff"
                            : line.difference < 0
                              ? "num workshop-diff negative"
                              : "num workshop-diff positive"
                        }
                      >
                        {line.difference === null ? "–" : formatSigned(line.difference)}
                        {moved && <div className="part-picker-hint">{moved}</div>}
                      </td>
                    )}
                    {shows && (
                      <td className="num">
                        {line.difference_value === null
                          ? line.difference
                            ? "Inköpspris saknas"
                            : "–"
                          : formatValue(line.difference_value)}
                      </td>
                    )}
                    <td>{who.length ? who.map(personName).join(", ") : "–"}</td>
                    <td>
                      {canEdit ? (
                        <select
                          className="panel-select"
                          aria-label={`Orsak för ${line.article_number}`}
                          value={line.reason ?? ""}
                          onChange={(event) =>
                            void update(line, { reason: (event.target.value || null) as CountReason | null })
                          }
                          disabled={busy}
                        >
                          <option value="">Ingen</option>
                          {REASONS.map((reason) => (
                            <option key={reason} value={reason}>
                              {COUNT_REASON_LABELS[reason]}
                            </option>
                          ))}
                        </select>
                      ) : line.reason ? (
                        COUNT_REASON_LABELS[line.reason]
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="notes-cell">
                      {canEdit ? (
                        <NoteField
                          line={line}
                          busy={busy}
                          onSave={(note) => update(line, { note })}
                        />
                      ) : (
                        line.note || "–"
                      )}
                      {line.entries
                        .filter((entry) => entry.round === line.round && entry.comment)
                        .map((entry) => (
                          <div key={entry.id} className="part-picker-hint">
                            {entry.comment}
                          </div>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type NoteProps = {
  line: StockCountLine;
  busy: boolean;
  onSave: (note: string | null) => Promise<void>;
};

// Saved when the field is left with a changed text.
function NoteField({ line, busy, onSave }: NoteProps) {
  const [text, setText] = useState(line.note ?? "");
  const [shown, setShown] = useState(line.note);
  // A note saved elsewhere (or by someone else) replaces the field.
  if (line.note !== shown) {
    setShown(line.note);
    setText(line.note ?? "");
  }

  return (
    <input
      className="panel-select"
      aria-label={`Notering för ${line.article_number}`}
      value={text}
      maxLength={2000}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text.trim() !== (line.note ?? "")) void onSave(text.trim() || null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      disabled={busy}
    />
  );
}

export default StockCountLines;
