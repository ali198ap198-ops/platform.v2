import { useMemo, useState, type Ref } from "react";
import type { Part } from "../shared/types";
import { buildPartSearchIndex, partForEnter, searchParts } from "./partSearch";
import { formatDateTime } from "../shared/utils";
import { formatQuantity } from "../shared/quantities";
import { parseGs1, partForGs1, type Gs1 } from "../shared/gs1";

const MAX_RESULTS = 8;

type PartPickerProps = {
  parts: Part[];
  selectedPart: Part | null;
  onSelect: (part: Part | null) => void;
  inputRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
  // A scanned GS1 code (GTIN with batch, serial number or date): called
  // after onSelect with what the code says, and the units one scan means.
  onGs1?: (part: Part, gs1: Gs1, quantity: number) => void;
  // No stock shown: a blind count must not tell the counter what to expect.
  hideStock?: boolean;
};

// Search by article number, active alias or name; Enter selects the part
// whose number or alias equals the query (or the single match), so a known
// number needs no mouse interaction. Retired numbers are listed as
// historical information only: they have no button and Enter never picks
// them (see partForEnter).
function PartPicker({
  parts,
  selectedPart,
  onSelect,
  inputRef,
  disabled = false,
  onGs1,
  hideStock = false,
}: PartPickerProps) {
  const [query, setQuery] = useState("");

  // Keys are prepared once per parts list; a keystroke only searches them,
  // and unrelated re-renders reuse the last result.
  const index = useMemo(() => buildPartSearchIndex(parts), [parts]);
  const result = useMemo(
    () => searchParts(index, query, MAX_RESULTS),
    [index, query]
  );

  // Clearing the query on selection means the picker shows an empty search
  // again when the parent resets the selection after a successful save.
  function choose(part: Part) {
    setQuery("");
    onSelect(part);
  }

  if (selectedPart) {
    return (
      <div className="part-picker-selected">
        <div>
          <strong>{selectedPart.article_number}</strong>
          <span>{selectedPart.name}</span>
        </div>
        {!hideStock && (
          <span className="stock-pill">
            Saldo: {selectedPart.stock_quantity}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            setQuery("");
            onSelect(null);
          }}
          disabled={disabled}
        >
          Byt artikel
        </button>
      </div>
    );
  }

  const { matches, total, historical, historicalTotal, historicalExact } =
    result;
  const hasQuery = result.needle.length > 0;

  return (
    <div className="part-picker">
      <input
        ref={inputRef}
        type="search"
        className="user-role-select"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            const gs1 = onGs1 ? parseGs1(query) : null;
            const scanned = gs1 ? partForGs1(parts, gs1) : null;
            if (gs1 && scanned) {
              choose(scanned.part);
              onGs1?.(scanned.part, gs1, scanned.quantity);
              return;
            }
            const match = partForEnter(result);
            if (match) choose(match.part);
          }
        }}
        placeholder="Sök artikelnummer, alias eller namn"
        aria-label="Sök artikel"
        disabled={disabled}
      />

      {hasQuery && (
        <div className="part-picker-results">
          {matches.length === 0 && historical.length === 0 && (
            <p className="part-picker-hint">Ingen artikel matchar sökningen.</p>
          )}

          {matches.map((match) => (
            <button
              type="button"
              key={match.part.id}
              className="part-picker-option"
              onClick={() => choose(match.part)}
              disabled={disabled}
            >
              <span>
                <strong>{match.part.article_number}</strong> {match.part.name}
                {match.via === "alias" && (
                  <span className="part-picker-alias">
                    Träff på alias {match.alias}
                  </span>
                )}
                {match.via === "barcode" && (
                  <span className="part-picker-alias">
                    Träff på streckkod {match.alias}
                  </span>
                )}
              </span>
              {!hideStock && (
                <span className="stock-pill">
                  Saldo: {formatQuantity(match.part.stock_quantity, match.part.unit)}
                </span>
              )}
            </button>
          ))}
          {total > matches.length && (
            <p className="part-picker-hint">
              Visar {matches.length} av {total} träffar. Förfina sökningen.
            </p>
          )}

          {historical.length > 0 && (
            <div className="part-picker-historical" role="note">
              <p className="part-picker-historical-heading">
                Historiska nummer – kan inte väljas
              </p>
              {historical.map((match) => (
                <div
                  key={match.part.id}
                  className="part-picker-historical-item"
                  aria-disabled="true"
                >
                  <span>
                    <s>{match.number}</s> pensionerades{" "}
                    {formatDateTime(match.retiredAt)}.
                  </span>
                  <span>
                    {match.active ? "Tillhör idag artikel" : "Nuvarande nummer:"}{" "}
                    <strong>{match.part.article_number}</strong> {match.part.name}
                    {match.active && " (finns bland träffarna ovan)"}
                  </span>
                </div>
              ))}
              {historicalTotal > historical.length && (
                <p className="part-picker-hint">
                  Visar {historical.length} av {historicalTotal} historiska träffar.
                </p>
              )}
              <p className="part-picker-hint">
                {matches.length === 0
                  ? "Sök på artikelns nuvarande nummer för att välja den."
                  : historicalExact > 0
                    ? "Numret har använts tidigare och väljs inte automatiskt med Enter – kontrollera och välj artikel i listan ovan."
                    : "Sökningen matchar även pensionerade nummer – välj artikel i listan ovan."}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default PartPicker;
