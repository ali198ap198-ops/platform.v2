import { Suspense, lazy, useCallback, useState } from "react";
import { ScanBarcode } from "lucide-react";
// The barcode reader is large: load it the first time someone scans.
const BarcodeScanner = lazy(() => import("./BarcodeScanner"));
import { findParts, formatMoney, partForCode, type CodeMatch } from "./jobLogic";
import { formatQuantity, parseQuantity, quantityProblem } from "../workshop/quantities";
import type { StockPart } from "./types";

// A package barcode (or any code with a factor other than one) means a
// fixed amount. Otherwise the amount is one piece, or asked for when the
// part is sold in decimals.
function fixedQuantity(match: CodeMatch): number | undefined {
  return match.package || match.quantity !== 1 ? match.quantity : undefined;
}

type Props = {
  parts: StockPart[];
  onPick: (part: StockPart, quantity: number) => void;
  placeholder?: string;
  busy?: boolean;
};

// Find a part by scanning, typing a code (a hand scanner types the code and
// presses Enter) or searching by name or shelf. A package barcode adds its
// number of units at once. Parts sold by the litre or metre ask for the
// amount first; pieces are added one at a time.
function PartAdder({ parts, onPick, placeholder, busy }: Props) {
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState("");
  // A part sold in decimals, waiting for its amount.
  const [measuring, setMeasuring] = useState<StockPart | null>(null);
  const [amount, setAmount] = useState("");
  const hits = findParts(parts, query);

  const choose = useCallback(
    (part: StockPart, quantity?: number) => {
      setQuery("");
      setNotice("");
      if (quantity === undefined && !part.whole_units) {
        setMeasuring(part);
        setAmount("");
        return;
      }
      onPick(part, quantity ?? 1);
    },
    [onPick],
  );

  const handleCode = useCallback(
    (code: string) => {
      setScanning(false);
      const match = partForCode(parts, code);
      if (match) {
        choose(match.part, fixedQuantity(match));
      } else {
        setQuery(code);
        setNotice(`Koden ${code} finns inte bland artiklarna.`);
      }
    },
    [parts, choose],
  );
  const closeScanner = useCallback(() => setScanning(false), []);

  const amountValue = measuring ? parseQuantity(amount, measuring) : null;

  return (
    <div className="part-adder">
      <div className="part-adder-row">
        <input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setNotice("");
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            const match = partForCode(parts, query);
            if (match) choose(match.part, fixedQuantity(match));
            else if (hits.length === 1) choose(hits[0]);
            else if (query.trim() && hits.length === 0) setNotice("Ingen artikel med den koden.");
          }}
          placeholder={placeholder ?? "Skanna, skriv kod eller sök, t.ex. broms"}
          inputMode="search"
          autoComplete="off"
          aria-label="Sök artikel"
          disabled={busy}
        />
        <button type="button" className="button primary" onClick={() => setScanning(true)} disabled={busy}>
          <ScanBarcode size={20} />
          Skanna
        </button>
      </div>

      {notice && <p className="job-note warn">{notice}</p>}
      {query.trim() && hits.length === 0 && !notice && <p className="job-note">Ingen artikel hittades.</p>}

      {measuring && (
        <form
          className="part-amount"
          onSubmit={(event) => {
            event.preventDefault();
            if (amountValue === null) return;
            setMeasuring(null);
            onPick(measuring, amountValue);
          }}
        >
          <label>
            Hur mycket {measuring.name}?
            <span className="part-amount-row">
              <input
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                inputMode="decimal"
                autoFocus
                aria-label={`Mängd i ${measuring.unit}`}
              />
              <span>{measuring.unit}</span>
            </span>
          </label>
          {quantityProblem(amount, measuring) && <p className="job-note warn">{quantityProblem(amount, measuring)}</p>}
          <div className="part-amount-row">
            <button type="submit" className="button primary" disabled={busy || amountValue === null}>
              Lägg till
            </button>
            <button type="button" className="button ghost" onClick={() => setMeasuring(null)}>
              Avbryt
            </button>
          </div>
        </form>
      )}

      {hits.length > 0 && (
        <ul className="part-hits">
          {hits.map((part) => (
            <li key={part.id}>
              <button type="button" onClick={() => choose(part)} disabled={busy}>
                <span>
                  <strong>{part.name}</strong>
                  <small>{part.article_number}</small>
                </span>
                <small>
                  {part.location ? `Hylla ${part.location} · ` : ""}
                  {formatQuantity(part.stock_quantity, part.unit)}
                  {part.unit_price !== undefined ? ` · ${formatMoney(part.unit_price)}/${part.unit}` : ""}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}

      {scanning && (
        <Suspense fallback={<p className="job-note">Startar kameran...</p>}>
          <BarcodeScanner onCode={handleCode} onClose={closeScanner} />
        </Suspense>
      )}
    </div>
  );
}

export default PartAdder;
