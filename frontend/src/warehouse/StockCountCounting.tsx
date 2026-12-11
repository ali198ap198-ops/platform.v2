import { Suspense, lazy, useMemo, useRef, useState, type FormEvent } from "react";
import { Camera, Minus, Plus } from "lucide-react";
import type {
  Part,
  StockCountDetail,
  StockCountEntryCreate,
  StockCountLine,
  StockCountUnknownCreate,
  StockLocation,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import PartPicker from "./PartPicker";
import { isActive, KIND_LABELS, locationLabel, treeRows } from "../shared/locations";
import { formatNumber, formatQuantity, parseQuantity, quantityProblem, quantityStep } from "../shared/quantities";
import { bestBeforeText, todayIso, trackingOf } from "../shared/lots";
import type { Gs1 } from "../shared/gs1";
import {
  countLocations,
  draftProblem,
  linesAt,
  locationsInScope,
  noneDraft,
  pendingEntries,
  pendingFromDrafts,
  stepDraft,
  totalWithPending,
  addToDraft,
  resolveScan,
  type CountDrafts,
} from "./stockCounts";

// The camera reader is large: loaded the first time someone scans here.
const BarcodeScanner = lazy(() => import("../shared/BarcodeScanner"));

type Props = {
  count: StockCountDetail;
  parts: Part[];
  locations: StockLocation[];
  drafts: CountDrafts;
  onDraftsChange: (drafts: CountDrafts) => void;
  /** Saves the entries; resolves when saved. */
  onSave: (entries: StockCountEntryCreate[]) => Promise<void>;
  onUnknown: (data: StockCountUnknownCreate) => Promise<void>;
  busy: boolean;
};

const LOT_WORD = { serial: "Serienr", batch: "Batch", none: "" } as const;

/**
 * Counting a location: its lines with plus and minus, "none here", goods
 * found that the count did not expect, and goods that are not in the
 * article register. Counted amounts are kept until "Spara räkning", then
 * saved together.
 */
function StockCountCounting({ count, parts, locations, drafts, onDraftsChange, onSave, onUnknown, busy }: Props) {
  const places = useMemo(() => countLocations(count.lines), [count.lines]);
  const scope = useMemo(
    () => treeRows(locationsInScope(locations.filter(isActive), count.location_id)),
    [locations, count.location_id],
  );
  // The first location with lines not counted yet, else the first one.
  const [chosen, setChosen] = useState("");
  const placeId =
    chosen ||
    places.find((place) => place.counted < place.lines)?.location_id ||
    places[0]?.location_id ||
    scope[0]?.location.id ||
    "";
  const here = linesAt(count.lines, placeId);
  const pending = pendingFromDrafts(drafts, count.lines);
  const toSave = pendingEntries(count.lines, pending);
  const problems = count.lines.filter((line) => draftProblem(drafts, line) !== "");
  const linesByPlace = new Map(places.map((place) => [place.location_id, place]));

  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  // Scanning: a shelf label moves to the shelf, a part adds one (or the
  // package's units) to its line here.
  const [scanText, setScanText] = useState("");
  const [scanMessage, setScanMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [camera, setCamera] = useState(false);
  const [lastLine, setLastLine] = useState("");
  // A part found where the count did not expect it: offered in "Hittat".
  const [foundPreset, setFoundPreset] = useState<{ part: Part; at: number } | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);

  function handleScan(code: string) {
    const places = scope.map((row) => row.location);
    const result = resolveScan(code, placeId, places, count.lines, parts);
    const partOf = (id: string) => parts.find((part) => part.id === id);
    const placeName = (id: string) => {
      const place = places.find((item) => item.id === id);
      return place ? locationLabel(place) : "en annan plats";
    };
    setScanText("");
    setSaved("");
    switch (result.kind) {
      case "place":
        setChosen(result.locationId);
        setLastLine("");
        setScanMessage({ text: `Räknar nu ${placeName(result.locationId)}.`, ok: true });
        break;
      case "line": {
        const line = count.lines.find((item) => item.id === result.lineId);
        if (!line) break;
        const next = addToDraft(drafts, line, result.amount);
        onDraftsChange(next);
        setLastLine(line.id);
        setScanMessage(
          next === drafts
            ? { text: `${line.article_number}: kan inte bli fler här.`, ok: false }
            : { text: `+${formatNumber(result.amount)} ${line.article_number} ${line.part_name}.`, ok: true },
        );
        break;
      }
      case "lots":
        setScanMessage({ text: `${partOf(result.partId)?.article_number ?? "Artikeln"} har flera batcher här: välj raden nedan.`, ok: false });
        break;
      case "elsewhere":
      case "not-here": {
        const part = partOf(result.partId);
        if (part) setFoundPreset({ part, at: Date.now() });
        setScanMessage({
          text:
            result.kind === "elsewhere"
              ? `${part?.article_number ?? "Artikeln"} ska enligt systemet finnas på ${result.locationIds.map(placeName).join(", ")}. Ligger den här: fyll i antal under "Hittat på platsen".`
              : `${part?.article_number ?? "Artikeln"} ingår inte i den här inventeringen här. Fyll i antal under "Hittat på platsen".`,
          ok: false,
        });
        break;
      }
      default:
        setScanMessage({ text: `Hittar ingen hylla eller artikel med koden ${code.trim()}.`, ok: false });
    }
    scanRef.current?.focus();
  }

  async function save() {
    if (busy || toSave.length === 0 || problems.length > 0) return;
    setError("");
    setSaved("");
    try {
      await onSave(toSave);
      setSaved(`Sparat: ${toSave.length} ${toSave.length === 1 ? "rad" : "rader"}.`);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara räkningen."));
    }
  }

  return (
    <div className="panel-card count-panel">
      <h2>Räkna</h2>
      <form
        className="count-scan"
        onSubmit={(event) => {
          event.preventDefault();
          if (scanText.trim()) handleScan(scanText);
        }}
      >
        <label>
          Skanna hylla eller artikel
          <input
            ref={scanRef}
            className="panel-select"
            value={scanText}
            placeholder="Hyllkod, streckkod eller artikelnummer"
            autoComplete="off"
            enterKeyHint="go"
            onChange={(event) => setScanText(event.target.value)}
            disabled={busy}
          />
        </label>
        <button type="button" className="button secondary" onClick={() => setCamera(true)} disabled={busy}>
          <Camera size={18} /> Kamera
        </button>
      </form>
      {scanMessage && (
        <div className={`${scanMessage.ok ? "workshop-success" : "workshop-warning"} workshop-form-message`} role="status">
          {scanMessage.text}
        </div>
      )}
      {camera && (
        <Suspense fallback={null}>
          <BarcodeScanner
            onCode={(code) => {
              setCamera(false);
              handleScan(code);
            }}
            onClose={() => setCamera(false)}
          />
        </Suspense>
      )}

      <div className="panel-form-grid">
        <label>
          Plats att räkna
          <select
            className="panel-select"
            value={placeId}
            onChange={(event) => setChosen(event.target.value)}
            disabled={busy}
          >
            {scope.map(({ location, depth }) => {
              const place = linesByPlace.get(location.id);
              return (
                <option key={location.id} value={location.id}>
                  {"  ".repeat(depth)}
                  {location.kind === "vehicle" ? `${KIND_LABELS.vehicle}: ` : ""}
                  {locationLabel(location)}
                  {place ? ` (${place.counted}/${place.lines} räknade)` : ""}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      {here.length === 0 ? (
        <p className="part-picker-hint">
          Inget att räkna här enligt systemet. Finns det något, lägg till det under "Hittat på platsen".
        </p>
      ) : (
        <ul className="count-lines">
          {here.map((line) => (
            <CountRow
              key={line.id}
              line={line}
              scanned={line.id === lastLine}
              showExpected={count.shows_expected}
              draft={drafts[line.id] ?? ""}
              problem={draftProblem(drafts, line)}
              total={totalWithPending(line, pending)}
              hasPending={pending[line.id] !== undefined}
              busy={busy}
              onText={(text) => onDraftsChange({ ...drafts, [line.id]: text })}
              onStep={(step) => onDraftsChange(stepDraft(drafts, line, step))}
              onNone={() => onDraftsChange(noneDraft(drafts, line))}
            />
          ))}
        </ul>
      )}

      <div className="count-save-bar">
        <button
          type="button"
          className="panel-primary-button"
          onClick={() => void save()}
          disabled={busy || toSave.length === 0 || problems.length > 0}
        >
          {busy ? "Sparar..." : `Spara räkning${toSave.length ? ` (${toSave.length})` : ""}`}
        </button>
        {toSave.length > 0 && (
          <button type="button" onClick={() => onDraftsChange({})} disabled={busy}>
            Rensa osparat
          </button>
        )}
      </div>
      {problems.length > 0 && (
        <div className="workshop-warning workshop-form-message">
          Rätta antalen som är markerade innan du sparar.
        </div>
      )}
      {error && <div className="document-error workshop-form-message">{error}</div>}
      {saved && <div className="workshop-success workshop-form-message">{saved}</div>}

      <FoundForm
        parts={parts}
        placeId={placeId}
        hideStock={!count.shows_expected}
        preset={foundPreset}
        busy={busy}
        onAdd={async (entry) => {
          setSaved("");
          await onSave([entry]);
        }}
      />
      <UnknownForm placeId={placeId} busy={busy} onAdd={onUnknown} />
    </div>
  );
}

type RowProps = {
  line: StockCountLine;
  // The line the last scan counted.
  scanned: boolean;
  showExpected: boolean;
  draft: string;
  problem: string;
  total: number;
  hasPending: boolean;
  busy: boolean;
  onText: (text: string) => void;
  onStep: (step: 1 | -1) => void;
  onNone: () => void;
};

function CountRow({ line, scanned, showExpected, draft, problem, total, hasPending, busy, onText, onStep, onNone }: RowProps) {
  const today = todayIso();
  return (
    <li className={`count-line ${line.counted !== null ? "counted" : ""} ${problem ? "has-problem" : ""} ${scanned ? "scanned" : ""}`}>
      <div className="count-line-part">
        <strong>{line.article_number}</strong> <span>{line.part_name}</span>
        {line.lot_number && (
          <span className="part-row-description">
            {LOT_WORD[line.tracking]} {line.lot_number}
            {line.lot_best_before ? `, ${bestBeforeText(line.lot_best_before, today)}` : ""}
          </span>
        )}
        <span className="count-line-badges">
          {line.found && <span className="count-badge">Hittad</span>}
          {line.recount && <span className="count-badge warn">Räkna om</span>}
        </span>
      </div>
      <div className="count-line-numbers">
        {showExpected && line.expected !== null && (
          <span>Förväntat {formatQuantity(line.expected, line.unit)}</span>
        )}
        <span>
          Räknat {line.counted === null ? "–" : formatQuantity(line.counted, line.unit)}
          {hasPending && <strong> → {formatNumber(total)}</strong>}
        </span>
      </div>
      <div className="count-line-input">
        <button
          type="button"
          className="count-step"
          aria-label={`En mindre ${line.article_number}`}
          onClick={() => onStep(-1)}
          disabled={busy}
        >
          <Minus size={18} />
        </button>
        <input
          className="panel-select count-amount"
          inputMode={line.whole_units ? "numeric" : "decimal"}
          value={draft}
          placeholder="+0"
          aria-label={`Antal att lägga till för ${line.article_number}${line.lot_number ? ` ${line.lot_number}` : ""}`}
          aria-invalid={problem !== ""}
          onChange={(event) => onText(event.target.value)}
          disabled={busy}
        />
        <button
          type="button"
          className="count-step"
          aria-label={`En till ${line.article_number}`}
          onClick={() => onStep(1)}
          disabled={busy}
        >
          <Plus size={18} />
        </button>
        <button
          type="button"
          className="count-none"
          onClick={onNone}
          disabled={busy || line.counted !== null}
          title="Räknat: inget finns här"
        >
          0 här
        </button>
      </div>
      {problem && <div className="workshop-warning count-line-problem">{problem}</div>}
    </li>
  );
}

type FoundProps = {
  parts: Part[];
  placeId: string;
  hideStock: boolean;
  // A scanned part to add here; `at` tells two scans of it apart.
  preset: { part: Part; at: number } | null;
  busy: boolean;
  onAdd: (entry: StockCountEntryCreate) => Promise<void>;
};

// Goods of a known part where the count did not expect them: saved at
// once as a line of their own (or added to the part's line here).
function FoundForm({ parts, placeId, hideStock, preset, busy, onAdd }: FoundProps) {
  const [part, setPart] = useState<Part | null>(null);
  const [lotNumber, setLotNumber] = useState("");
  const [bestBefore, setBestBefore] = useState("");
  const [amount, setAmount] = useState("1");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [presetSeen, setPresetSeen] = useState(preset?.at ?? 0);
  if (preset && preset.at !== presetSeen) {
    setPresetSeen(preset.at);
    setPart(preset.part);
    setLotNumber("");
    setBestBefore("");
    setAmount("1");
  }

  const tracking = trackingOf(part);
  const quantity = parseQuantity(amount, part, false);
  const lotMissing = tracking !== "none" && lotNumber.trim() === "";
  const serialTooMany = tracking === "serial" && quantity !== null && quantity > 1;

  function choose(next: Part | null) {
    setPart(next);
    setLotNumber("");
    setBestBefore("");
    setAmount("1");
  }

  function scanned(next: Part, gs1: Gs1, units: number) {
    setLotNumber(gs1.serial ?? gs1.batch ?? "");
    setBestBefore(gs1.bestBefore ?? "");
    setAmount(String(units).replace(".", ","));
    setPart(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!part || !placeId || quantity === null || lotMissing || serialTooMany || busy) return;
    setError("");
    setDone("");
    try {
      await onAdd({
        part_id: part.id,
        location_id: placeId,
        lot_number: tracking === "none" ? null : lotNumber.trim(),
        best_before: tracking === "none" || !bestBefore ? null : bestBefore,
        quantity,
      });
      setDone(`${part.article_number} lades till.`);
      choose(null);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte lägga till artikeln."));
    }
  }

  return (
    <form className="count-subform" onSubmit={submit}>
      <h3>Hittat på platsen</h3>
      <p className="part-picker-hint">En artikel som inte står i listan här: sök, skanna eller skriv numret.</p>
      <div className="panel-form-grid">
        <div className="workshop-field">
          <span>Artikel</span>
          <PartPicker
            parts={parts}
            selectedPart={part}
            onSelect={choose}
            onGs1={scanned}
            hideStock={hideStock}
            disabled={busy}
          />
        </div>
        {part && tracking !== "none" && (
          <label>
            {tracking === "serial" ? "Serienummer" : "Batchnummer"}
            <input
              className="panel-select"
              value={lotNumber}
              maxLength={100}
              onChange={(event) => setLotNumber(event.target.value)}
              disabled={busy}
              required
            />
          </label>
        )}
        {part && tracking !== "none" && part.tracks_best_before && (
          <label>
            Bäst före (för en ny batch)
            <input
              className="panel-select"
              type="date"
              value={bestBefore}
              onChange={(event) => setBestBefore(event.target.value)}
              disabled={busy}
            />
          </label>
        )}
        {part && (
          <label>
            Antal ({part.unit})
            <input
              className="panel-select"
              type="number"
              min={0}
              step={quantityStep(part)}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              disabled={busy}
              required
            />
          </label>
        )}
      </div>
      {part && quantityProblem(amount, part) && (
        <div className="workshop-warning workshop-form-message">{quantityProblem(amount, part)}</div>
      )}
      {serialTooMany && (
        <div className="workshop-warning workshop-form-message">Ett serienummer är en enhet.</div>
      )}
      {error && <div className="document-error workshop-form-message">{error}</div>}
      {done && <div className="workshop-success workshop-form-message">{done}</div>}
      <button
        type="submit"
        disabled={busy || !part || !placeId || quantity === null || lotMissing || serialTooMany}
      >
        Lägg till
      </button>
    </form>
  );
}

type UnknownProps = {
  placeId: string;
  busy: boolean;
  onAdd: (data: StockCountUnknownCreate) => Promise<void>;
};

// Goods that are not in the article register. They change no stock; the
// one who reviews links them to a part or dismisses them.
function UnknownForm({ placeId, busy, onAdd }: UnknownProps) {
  const [description, setDescription] = useState("");
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("1");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  // Any unit: decimals are allowed until the goods are linked to a part.
  const quantity = parseQuantity(amount, { whole_units: false }, false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!placeId || !description.trim() || quantity === null || busy) return;
    setError("");
    setDone("");
    try {
      await onAdd({
        location_id: placeId,
        description: description.trim(),
        code: code.trim() || null,
        quantity,
      });
      setDone(`"${description.trim()}" registrerades som okänd vara.`);
      setDescription("");
      setCode("");
      setAmount("1");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera varan."));
    }
  }

  return (
    <form className="count-subform" onSubmit={submit}>
      <h3>Okänd vara</h3>
      <p className="part-picker-hint">
        Något som inte finns i artikelregistret. Beskriv det; granskaren kopplar det till en artikel eller avfärdar det.
      </p>
      <div className="panel-form-grid">
        <label>
          Beskrivning
          <input
            className="panel-select"
            value={description}
            maxLength={255}
            onChange={(event) => setDescription(event.target.value)}
            disabled={busy}
            required
          />
        </label>
        <label>
          Kod på förpackningen (valfri)
          <input
            className="panel-select"
            value={code}
            maxLength={100}
            onChange={(event) => setCode(event.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Antal
          <input
            className="panel-select"
            type="number"
            min={0}
            step="0.001"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={busy}
            required
          />
        </label>
      </div>
      {error && <div className="document-error workshop-form-message">{error}</div>}
      {done && <div className="workshop-success workshop-form-message">{done}</div>}
      <button type="submit" disabled={busy || !placeId || !description.trim() || quantity === null}>
        Registrera okänd vara
      </button>
    </form>
  );
}

export default StockCountCounting;
