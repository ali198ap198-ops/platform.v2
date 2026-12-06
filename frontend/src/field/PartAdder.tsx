import { Suspense, lazy, useCallback, useEffect, useEffectEvent, useState } from "react";
import { ScanBarcode } from "lucide-react";
import { EMPTY_WEDGE, feedKey, isTypingTarget } from "../shared/scannerInput";
import { scanFeedback } from "../shared/scanFeedback";
// The barcode reader is large: load it the first time someone scans.
const BarcodeScanner = lazy(() => import("../shared/BarcodeScanner"));
import { findParts, formatMoney, partForCode, type CodeMatch } from "../shared/jobLogic";
import { formatQuantity, parseQuantity, quantityProblem } from "../shared/quantities";
import { parseGs1, partForGs1, type Gs1 } from "../shared/gs1";
import type { StockPart } from "../shared/jobTypes";

// A package barcode (or any code with a factor other than one) means a
// fixed amount. Otherwise the amount is one piece, or asked for when the
// part is sold in decimals.
function fixedQuantity(match: CodeMatch): number | undefined {
  return match.package || match.quantity !== 1 ? match.quantity : undefined;
}

// "Servicebil: 2 st (totalt 6 st)", or "Hylla 14B · 6 st" without a source.
function stockText(part: StockPart, source: { label: string; quantity: number } | null): string {
  if (!source) {
    return `${part.location ? `Hylla ${part.location} · ` : ""}${formatQuantity(part.stock_quantity, part.unit)}`;
  }
  const here = `${source.label}: ${formatQuantity(source.quantity, part.unit)}`;
  return source.quantity === part.stock_quantity
    ? here
    : `${here} (totalt ${formatQuantity(part.stock_quantity, part.unit)})`;
}

type Props = {
  parts: StockPart[];
  // `gs1`: a scanned GS1 code, which can name the batch or serial number.
  onPick: (part: StockPart, quantity: number, gs1?: Gs1) => void;
  placeholder?: string;
  busy?: boolean;
  // Where the part would be taken from and the stock there, shown in the
  // hits; without it the shelf and the total are shown.
  where?: (part: StockPart) => { label: string; quantity: number } | null;
};

// Find a part by scanning with the camera or a hand scanner, typing a code
// or searching by name or shelf. Every scan is confirmed by a beep and a
// buzz. A package barcode adds its
// number of units at once. Parts sold by the litre or metre ask for the
// amount first; pieces are added one at a time.
function PartAdder({ parts, onPick, placeholder, busy, where }: Props) {
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState("");
  // A part sold in decimals, waiting for its amount.
  const [measuring, setMeasuring] = useState<StockPart | null>(null);
  const [amount, setAmount] = useState("");
  // The GS1 code that found the part being measured, if any.
  const [measuringGs1, setMeasuringGs1] = useState<Gs1 | undefined>(undefined);
  const hits = findParts(parts, query);

  const choose = useCallback(
    (part: StockPart, quantity?: number, gs1?: Gs1) => {
      setQuery("");
      setNotice("");
      if (quantity === undefined && !part.whole_units) {
        setMeasuring(part);
        setMeasuringGs1(gs1);
        setAmount("");
        return;
      }
      onPick(part, quantity ?? 1, gs1);
    },
    [onPick],
  );

  // A GS1 code (GTIN with batch, serial number or date, as on medicine,
  // fluids and spare parts): the part by its GTIN, the amount from the
  // code's count or the package. True when it was one.
  const chooseGs1 = useCallback(
    (code: string) => {
      const gs1 = parseGs1(code);
      const match = gs1 ? partForGs1(parts, gs1) : null;
      if (!gs1 || !match) return false;
      const quantity = gs1.serial ? 1 : (gs1.count ?? (match.quantity !== 1 ? match.quantity : undefined));
      choose(match.part, quantity, gs1);
      return true;
    },
    [parts, choose],
  );

  // A scanned code: from the camera, or from a hand or Bluetooth scanner.
  const handleCode = useCallback(
    (code: string) => {
      setScanning(false);
      if (chooseGs1(code)) {
        scanFeedback(true);
        return;
      }
      const match = partForCode(parts, code);
      scanFeedback(Boolean(match));
      if (match) {
        choose(match.part, fixedQuantity(match));
      } else {
        setQuery(code);
        setNotice(`Koden ${code} finns inte bland artiklarna.`);
      }
    },
    [parts, choose, chooseGs1],
  );
  const closeScanner = useCallback(() => setScanning(false), []);

  // A hand scanner types into whatever has focus. Into the search field it
  // is handled like typing; anywhere else on the page the fast burst of
  // keys ending in Enter is taken as a scan.
  const wedgeCode = useEffectEvent((code: string) => {
    if (!busy && !scanning) handleCode(code);
  });
  useEffect(() => {
    let state = EMPTY_WEDGE;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
      const result = feedKey(state, event.key, event.timeStamp);
      state = result.state;
      if (result.code) {
        event.preventDefault();
        wedgeCode(result.code);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
            if (chooseGs1(query)) {
              scanFeedback(true);
              return;
            }
            const match = partForCode(parts, query);
            if (match) {
              scanFeedback(true);
              choose(match.part, fixedQuantity(match));
            } else if (hits.length === 1 && hits[0]) choose(hits[0]);
            else if (query.trim() && hits.length === 0) {
              scanFeedback(false);
              setNotice("Ingen artikel med den koden.");
            }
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
            onPick(measuring, amountValue, measuringGs1);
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
                  {stockText(part, where?.(part) ?? null)}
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
