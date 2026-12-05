import { Suspense, lazy, useCallback, useState } from "react";
import { ScanBarcode } from "lucide-react";
// The barcode reader is large: load it the first time someone scans.
const BarcodeScanner = lazy(() => import("./BarcodeScanner"));
import { findParts, formatMoney } from "./jobLogic";
import type { StockPart } from "./types";

type Props = {
  parts: StockPart[];
  onPick: (part: StockPart) => void;
  placeholder?: string;
  busy?: boolean;
};

// Find a part by scanning, typing a code (a hand scanner types the code and
// presses Enter) or searching by name or shelf.
function PartAdder({ parts, onPick, placeholder, busy }: Props) {
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState("");
  const hits = findParts(parts, query);

  function pick(part: StockPart) {
    setQuery("");
    setNotice("");
    onPick(part);
  }

  const handleCode = useCallback(
    (code: string) => {
      setScanning(false);
      const found = findParts(parts, code);
      if (found.length === 1) {
        setQuery("");
        setNotice("");
        onPick(found[0]);
      } else {
        setQuery(code);
        setNotice(`Koden ${code} finns inte bland artiklarna.`);
      }
    },
    [parts, onPick],
  );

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
            if (hits.length === 1) pick(hits[0]);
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

      {hits.length > 0 && (
        <ul className="part-hits">
          {hits.map((part) => (
            <li key={part.id}>
              <button type="button" onClick={() => pick(part)} disabled={busy}>
                <span>
                  <strong>{part.name}</strong>
                  <small>{part.article_number}</small>
                </span>
                <small>
                  {part.location ? `Hylla ${part.location} · ` : ""}
                  {part.stock_quantity} st
                  {part.unit_price !== undefined ? ` · ${formatMoney(part.unit_price)}` : ""}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}

      {scanning && (
        <Suspense fallback={<p className="job-note">Startar kameran...</p>}>
          <BarcodeScanner onCode={handleCode} onClose={() => setScanning(false)} />
        </Suspense>
      )}
    </div>
  );
}

export default PartAdder;
