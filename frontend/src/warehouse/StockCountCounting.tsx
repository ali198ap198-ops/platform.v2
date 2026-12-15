import {
  Suspense,
  lazy,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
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
import { EMPTY_WEDGE, feedKey, isTypingTarget } from "../shared/scannerInput";
import { scanFeedback } from "../shared/scanFeedback";
import { personName } from "../shared/utils";
import {
  COUNT_FILTER_LABELS,
  COUNT_SORT_LABELS,
  countLocations,
  countedProgress,
  deviationNote,
  draftFor,
  draftMode,
  draftNumber,
  draftProblem,
  filterCounts,
  filterLines,
  groupByPlace,
  lineEntry,
  locationsInScope,
  otherCounters,
  readQuickScan,
  sortLines,
  writeQuickScan,
  pendingEntries,
  pendingFromDrafts,
  stepDraft,
  totalWithPending,
  addToDraft,
  resolveScan,
  withDraftMode,
  type CountDrafts,
  type CountFilter,
  type CountSort,
  type DraftMode,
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
  /** The counter hides the expected stock while counting (blind). */
  hideExpected: boolean;
  onHideExpectedChange: (hide: boolean) => void;
  busy: boolean;
  /** The counter: to see when someone else counted the same line. */
  userId: string;
};

const localStore = () => (typeof window !== "undefined" ? window.localStorage : undefined);

const LOT_WORD = { serial: "Serienr", batch: "Batch", none: "" } as const;
const FILTERS = Object.keys(COUNT_FILTER_LABELS) as CountFilter[];

type ScanMessage = {
  text: string;
  ok: boolean;
  // A next step offered with the message (one tap).
  action?: { label: string; run: () => void };
  second?: { label: string; run: () => void };
};

// A phone keyboard should not pop up by itself; a computer (or a phone
// with a Bluetooth scanner, after the first Enter) gets the focus.
const finePointer = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches === true;

/**
 * Counting, made for the floor: scan (or tap) a part, type the number,
 * Enter saves the line and the scanner field is ready for the next. The
 * list is in the order you walk the shelves, with a progress bar and
 * filters for what is left. A part already counted adds by default (a
 * second box found further on) and can replace the total instead. "0 st
 * (Tom hylla)" saves an empty bin with one tap. Saved lines that differ
 * noticeably from the stock ask, right on the line, for a second look.
 */
function StockCountCounting({
  count,
  parts,
  locations,
  drafts,
  onDraftsChange,
  onSave,
  onUnknown,
  hideExpected,
  onHideExpectedChange,
  busy,
  userId,
}: Props) {
  const places = useMemo(() => countLocations(count.lines), [count.lines]);
  const scope = useMemo(
    () => treeRows(locationsInScope(locations.filter(isActive), count.location_id)),
    [locations, count.location_id],
  );
  // Where the counter is: a scanned shelf label, the shelf of the line
  // worked on, or the first shelf with lines left.
  const [chosen, setChosen] = useState("");
  const placeId =
    chosen ||
    places.find((place) => place.counted < place.lines)?.location_id ||
    places[0]?.location_id ||
    scope[0]?.location.id ||
    "";
  const placeName = (id: string) => {
    const place = scope.find((row) => row.location.id === id)?.location;
    return place ? locationLabel(place) : (places.find((item) => item.location_id === id)?.location_code ?? "en annan plats");
  };

  const blind = hideExpected || !count.shows_expected;
  const pending = pendingFromDrafts(drafts, count.lines);
  const toSave = pendingEntries(count.lines, pending);
  const problems = count.lines.filter((line) => draftProblem(drafts, line) !== "");

  const [filter, setFilter] = useState<CountFilter>("all");
  // Lines worked on since the filter was picked stay in view.
  const [keep, setKeep] = useState<ReadonlySet<string>>(new Set());
  // Lines saved here, whose deviation is shown until answered.
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  // The order of the list; deviations are unknown while counting blind.
  const [sortChoice, setSortChoice] = useState<CountSort>("shelf");
  const sort: CountSort = blind && sortChoice === "deviation" ? "shelf" : sortChoice;
  const shown = useMemo(() => sortLines(filterLines(count.lines, filter, keep), sort), [count.lines, filter, keep, sort]);
  // "Snabbläge": each scan of an article is one more, saved at once.
  const [quick, setQuick] = useState(() => readQuickScan(localStore()));
  // Quick scans not yet saved, per line, and those being saved.
  const quickQueue = useRef(new Map<string, number>());
  const quickSending = useRef(new Map<string, number>());
  const quickBusy = useRef(false);
  const groups = groupByPlace(shown);
  const counts = filterCounts(count);
  const progress = countedProgress(count);

  const [error, setError] = useState("");
  const [scanText, setScanText] = useState("");
  const [scanMessage, setScanMessage] = useState<ScanMessage | null>(null);
  const [camera, setCamera] = useState(false);
  const [activeLine, setActiveLine] = useState("");
  // The extra forms: kept mounted (hidden) so nothing typed is lost.
  const [extra, setExtra] = useState<"found" | "unknown" | null>(null);
  // A part found where the count did not expect it: offered in "Hittat".
  const [foundPreset, setFoundPreset] = useState<{ part: Part; at: number } | null>(null);
  // A code nothing matched: offered as an unknown article.
  const [unknownPreset, setUnknownPreset] = useState<{ code: string; at: number } | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focusRequest, setFocusRequest] = useState<{ lineId: string; at: number } | null>(null);
  // Keys typed into an amount field, to tell a scanner's burst from a person.
  const wedge = useRef({ state: EMPTY_WEDGE, before: "" });

  useEffect(() => {
    if (finePointer()) scanRef.current?.focus();
  }, []);

  // A line picked by a scan (or "Kontrollräkna"): its field gets the focus
  // with the number selected, so the count can be typed straight away.
  useEffect(() => {
    if (!focusRequest) return;
    const input = inputs.current.get(focusRequest.lineId);
    if (!input) return;
    input.focus();
    input.select();
    input.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [focusRequest]);

  function focusScan() {
    scanRef.current?.focus();
  }

  function pickFilter(next: CountFilter) {
    setFilter(next);
    setKeep(new Set());
  }

  function remember(lineId: string) {
    setKeep((current) => (current.has(lineId) ? current : new Set(current).add(lineId)));
  }

  function activate(line: StockCountLine, base: CountDrafts = drafts, amount?: number) {
    setChosen(line.location_id);
    setActiveLine(line.id);
    remember(line.id);
    if (amount !== undefined) onDraftsChange(addToDraft(base, line, amount));
    else if (base !== drafts) onDraftsChange(base);
    setFocusRequest({ lineId: line.id, at: Date.now() });
  }

  function handleScan(code: string, base: CountDrafts = drafts) {
    const scopePlaces = scope.map((row) => row.location);
    const result = resolveScan(code, placeId, scopePlaces, count.lines, parts);
    const partOf = (id: string) => parts.find((part) => part.id === id);
    setScanText("");
    setError("");
    if (base !== drafts) onDraftsChange(base);
    switch (result.kind) {
      case "place":
        scanFeedback(true);
        setChosen(result.locationId);
        setActiveLine("");
        setScanMessage({ text: `Räknar nu ${placeName(result.locationId)}.`, ok: true });
        focusScan();
        return;
      case "line": {
        const line = count.lines.find((item) => item.id === result.lineId);
        if (!line) break;
        // Someone else has counted this line: adding to it would count the
        // same boxes twice unless these are other ones.
        const others = line.counted !== null ? otherCounters(line, userId, personName) : [];
        const twice = others.length
          ? ` Obs: ${others.join(" och ")} har redan räknat raden (${formatQuantity(line.counted ?? 0, line.unit)}). Är det samma hylla, välj Skriv över.`
          : "";
        if (quick && !twice && drafts[line.id] === undefined) {
          quickAdd(line, result.amount);
          return;
        }
        const next = addToDraft(base, line, result.amount);
        if (next === base) {
          scanFeedback(false);
          setScanMessage({ text: `${line.article_number}: kan inte bli fler här.`, ok: false });
          activate(line, base);
          return;
        }
        scanFeedback(!twice);
        setScanMessage({
          text: `${line.article_number} ${line.part_name}: skriv antalet och tryck Enter.${twice}`,
          ok: !twice,
        });
        activate(line, base, result.amount);
        return;
      }
      case "lots": {
        scanFeedback(true);
        const first = count.lines.find((line) => line.part_id === result.partId && line.location_id === placeId);
        setScanMessage({ text: `${partOf(result.partId)?.article_number ?? "Artikeln"} har flera batcher här: välj raden.`, ok: false });
        if (first) activate(first, base);
        return;
      }
      case "elsewhere":
      case "not-here": {
        scanFeedback(false);
        const part = partOf(result.partId);
        const hereInstead = () => {
          if (part) setFoundPreset({ part, at: Date.now() });
          setExtra("found");
        };
        const there =
          result.kind === "elsewhere"
            ? count.lines.filter((line) => line.part_id === result.partId && line.tracking === "none")
            : [];
        const goThere = there.length === 1 ? there[0] : undefined;
        setScanMessage({
          text:
            result.kind === "elsewhere"
              ? `${part?.article_number ?? "Artikeln"} ska enligt systemet finnas på ${result.locationIds.map(placeName).join(", ")}.`
              : `${part?.article_number ?? "Artikeln"} ingår inte i inventeringen här.`,
          ok: false,
          action: goThere
            ? {
                label: `Räkna den på ${goThere.location_code}`,
                run: () => {
                  setScanMessage(null);
                  activate(goThere, drafts, 1);
                },
              }
            : undefined,
          second: { label: "Den ligger här – lägg till", run: hereInstead },
        });
        return;
      }
    }
    scanFeedback(false);
    const trimmed = code.trim();
    setScanMessage({
      text: `Hittar ingen hylla eller artikel med koden ${trimmed}.`,
      ok: false,
      action: {
        label: "Logga som okänd artikel",
        run: () => {
          setUnknownPreset({ code: trimmed, at: Date.now() });
          setExtra("unknown");
          setScanMessage(null);
        },
      },
    });
    focusScan();
  }

  // A hand scanner types into whatever has focus. Outside the fields (after
  // a tap on a button) its fast burst ending in Enter is taken as a scan.
  const wedgeCode = useEffectEvent((code: string) => {
    if (!camera) handleScan(code);
  });
  useEffect(() => {
    let state = EMPTY_WEDGE;
    const onKey = (event: globalThis.KeyboardEvent) => {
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

  function quickAdd(line: StockCountLine, amount: number) {
    const queue = quickQueue.current;
    queue.set(line.id, (queue.get(line.id) ?? 0) + amount);
    const total = (line.counted ?? 0) + (quickSending.current.get(line.id) ?? 0) + (queue.get(line.id) ?? 0);
    scanFeedback(true);
    setChosen(line.location_id);
    setActiveLine(line.id);
    remember(line.id);
    setScanMessage({
      text: `+${formatNumber(amount)} ${line.article_number} ${line.part_name}: totalt ${formatQuantity(total, line.unit)}.`,
      ok: true,
      action: { label: "Ångra senaste", run: () => quickUndo(line, amount) },
    });
    void quickFlush();
    focusScan();
  }

  // A scan too many: one less, saved as its own entry.
  function quickUndo(line: StockCountLine, amount: number) {
    const queue = quickQueue.current;
    queue.set(line.id, (queue.get(line.id) ?? 0) - amount);
    setScanMessage({ text: `Ångrat: ${line.article_number} ${formatNumber(-amount)}.`, ok: true });
    void quickFlush();
    focusScan();
  }

  // One request at a time; scans made meanwhile go in the next one.
  async function quickFlush() {
    if (quickBusy.current) return;
    quickBusy.current = true;
    try {
      while (quickQueue.current.size) {
        const batch = [...quickQueue.current].filter(([, quantity]) => quantity !== 0);
        quickQueue.current.clear();
        if (!batch.length) continue;
        quickSending.current = new Map(batch);
        try {
          await onSave(batch.map(([line_id, quantity]) => ({ line_id, quantity })));
        } catch (err) {
          scanFeedback(false);
          setError(workshopErrorMessage(err, "Kunde inte spara skanningen. Räkna raden igen."));
          quickQueue.current.clear();
          break;
        } finally {
          quickSending.current = new Map();
        }
      }
    } finally {
      quickBusy.current = false;
    }
  }

  async function saveLine(line: StockCountLine) {
    const problem = draftProblem(drafts, line);
    if (problem) {
      scanFeedback(false);
      setScanMessage({ text: `${line.article_number}: ${problem}`, ok: false });
      return;
    }
    const entry = lineEntry(drafts, line);
    if (!entry) {
      // Nothing typed, or the same total: nothing to save, on to the next.
      if (drafts[line.id] !== undefined) {
        const next = { ...drafts };
        delete next[line.id];
        onDraftsChange(next);
        setScanMessage({ text: `${line.article_number}: oförändrat.`, ok: true });
      }
      focusScan();
      return;
    }
    if (busy) return;
    const total = totalWithPending(line, pendingFromDrafts(drafts, [line]));
    setError("");
    try {
      await onSave([entry]);
      scanFeedback(true);
      setChecked((current) => new Set(current).add(line.id));
      remember(line.id);
      setScanMessage({
        text: `Sparat: ${line.article_number} ${line.part_name}, totalt ${formatQuantity(total, line.unit)}.`,
        ok: true,
      });
      setActiveLine("");
      focusScan();
    } catch (err) {
      scanFeedback(false);
      setError(workshopErrorMessage(err, "Kunde inte spara raden."));
    }
  }

  async function saveEmpty(line: StockCountLine) {
    if (busy || line.counted !== null) return;
    setError("");
    try {
      await onSave([{ line_id: line.id, quantity: 0 }]);
      scanFeedback(true);
      setChecked((current) => new Set(current).add(line.id));
      remember(line.id);
      setScanMessage({ text: `Sparat: ${line.article_number} – tom hylla (0 ${line.unit}).`, ok: true });
      if (finePointer()) focusScan();
    } catch (err) {
      scanFeedback(false);
      setError(workshopErrorMessage(err, "Kunde inte spara raden."));
    }
  }

  async function saveAll() {
    if (busy || toSave.length === 0 || problems.length > 0) return;
    setError("");
    try {
      await onSave(toSave);
      scanFeedback(true);
      setChecked((current) => new Set([...current, ...toSave.flatMap((entry) => ("line_id" in entry ? [entry.line_id] : []))]));
      setScanMessage({ text: `Sparat: ${toSave.length} ${toSave.length === 1 ? "rad" : "rader"}.`, ok: true });
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara räkningen."));
    }
  }

  function onAmountKey(line: StockCountLine, event: KeyboardEvent<HTMLInputElement>) {
    const result = feedKey(wedge.current.state, event.key, event.timeStamp);
    // A new burst starts: remember the field as it was before it.
    if (result.state.buffer.length === 1) wedge.current.before = drafts[line.id] ?? "";
    wedge.current.state = result.state;
    if (event.key === "Enter") {
      event.preventDefault();
      if (result.code) {
        // A scanner typed into the field: undo its characters and scan.
        const before = wedge.current.before;
        const base = { ...drafts };
        if (before === "") delete base[line.id];
        else base[line.id] = before;
        const code = result.code;
        handleScan(code, base);
        return;
      }
      void saveLine(line);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      onDraftsChange(stepDraft(drafts, line, event.key === "ArrowUp" ? 1 : -1));
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      focusScan();
    }
  }

  return (
    <div className="panel-card count-panel">
      <div className="count-progress" aria-live="polite">
        <div className="count-progress-text">
          <h2>Räkna</h2>
          <strong>{progress.text}</strong>
        </div>
        <div
          className="count-meter"
          role="progressbar"
          aria-label="Räknade rader"
          aria-valuemin={0}
          aria-valuemax={count.line_count}
          aria-valuenow={count.counted_count}
        >
          <span style={{ width: `${Math.round(progress.share * 100)}%` }} />
        </div>
      </div>
      <div className="count-chips" role="group" aria-label="Visa">
        {FILTERS.map((item) => (
          <button
            key={item}
            type="button"
            className={`count-chip ${filter === item ? "selected" : ""}`}
            aria-pressed={filter === item}
            onClick={() => pickFilter(item)}
          >
            {COUNT_FILTER_LABELS[item]} <span>{counts[item]}</span>
          </button>
        ))}
      </div>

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
          />
        </label>
        <button type="button" className="button secondary" onClick={() => setCamera(true)} disabled={busy}>
          <Camera size={18} /> Kamera
        </button>
      </form>
      {scanMessage && (
        <div className={`${scanMessage.ok ? "workshop-success" : "workshop-warning"} workshop-form-message count-scan-message`} role="status">
          <span>{scanMessage.text}</span>
          {(scanMessage.action || scanMessage.second) && (
            <span className="count-scan-actions">
              {scanMessage.action && (
                <button type="button" onClick={scanMessage.action.run} disabled={busy}>
                  {scanMessage.action.label}
                </button>
              )}
              {scanMessage.second && (
                <button type="button" onClick={scanMessage.second.run} disabled={busy}>
                  {scanMessage.second.label}
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {error && <div className="document-error workshop-form-message">{error}</div>}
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

      <div className="count-toolbar">
        <label>
          Plats
          <select
            className="panel-select"
            value={placeId}
            onChange={(event) => {
              setChosen(event.target.value);
              document.getElementById(`count-place-${event.target.value}`)?.scrollIntoView?.({ block: "start" });
            }}
          >
            {scope.map(({ location, depth }) => {
              const place = places.find((item) => item.location_id === location.id);
              return (
                <option key={location.id} value={location.id}>
                  {"  ".repeat(depth)}
                  {location.kind === "vehicle" ? `${KIND_LABELS.vehicle}: ` : ""}
                  {locationLabel(location)}
                  {place ? ` (${place.counted}/${place.lines})` : ""}
                </option>
              );
            })}
          </select>
        </label>
        <label className="workshop-checkbox count-blind">
          <input
            type="checkbox"
            checked={blind}
            disabled={!count.shows_expected}
            onChange={(event) => onHideExpectedChange(event.target.checked)}
          />
          Dölj förväntat saldo (blindräkning)
        </label>
        <label>
          Ordning
          <select className="panel-select" value={sort} onChange={(event) => setSortChoice(event.target.value as CountSort)}>
            {(Object.keys(COUNT_SORT_LABELS) as CountSort[])
              .filter((item) => !(blind && item === "deviation"))
              .map((item) => (
                <option key={item} value={item}>
                  {COUNT_SORT_LABELS[item]}
                </option>
              ))}
          </select>
        </label>
        <label className="workshop-checkbox count-quick">
          <input
            type="checkbox"
            checked={quick}
            onChange={(event) => {
              setQuick(event.target.checked);
              writeQuickScan(localStore(), event.target.checked);
              focusScan();
            }}
          />
          Snabbläge: varje skanning är +1 och sparas direkt
        </label>
      </div>
      {!count.shows_expected && (
        <p className="part-picker-hint">Inventeringen är blind: saldot visas för granskaren när den har skickats.</p>
      )}

      {filter === "unknowns" ? (
        <UnknownList count={count} onAdd={() => setExtra("unknown")} />
      ) : shown.length === 0 ? (
        <p className="part-picker-hint">
          {filter === "uncounted"
            ? "Allt är räknat."
            : filter === "deviations"
              ? "Inga avvikelser hittills."
              : 'Inget att räkna enligt systemet. Finns det något, lägg till det under "Hittat på platsen".'}
        </p>
      ) : (
        groups.map((group, index) => {
          const place = places.find((item) => item.location_id === group.location_id);
          // Sorted by name or deviation, a shelf can come back further down.
          const first = groups.findIndex((item) => item.location_id === group.location_id) === index;
          return (
            <section
              key={`${group.location_id}-${index}`}
              className="count-place"
              id={first ? `count-place-${group.location_id}` : undefined}
            >
              <h3 className={group.location_id === placeId ? "current" : ""}>
                {group.location_code}
                {place && (
                  <span>
                    {place.counted}/{place.lines}
                  </span>
                )}
              </h3>
              <ul className="count-lines">
                {group.lines.map((line) => {
                  const note = checked.has(line.id) ? deviationNote(line, blind) : "";
                  return (
                    <CountRow
                      key={line.id}
                      line={line}
                      active={line.id === activeLine}
                      showExpected={!blind}
                      draft={drafts[line.id]}
                      mode={draftMode(drafts, line.id)}
                      problem={draftProblem(drafts, line)}
                      total={totalWithPending(line, pending)}
                      hasPending={pending[line.id] !== undefined}
                      note={note}
                      busy={busy}
                      inputRef={(input) => {
                        if (input) inputs.current.set(line.id, input);
                        else inputs.current.delete(line.id);
                      }}
                      onFocus={() => {
                        setActiveLine(line.id);
                        setChosen(line.location_id);
                        remember(line.id);
                      }}
                      onText={(text) => {
                        const next = { ...drafts };
                        const value = draftFor(draftMode(drafts, line.id), text);
                        if (value === "") delete next[line.id];
                        else next[line.id] = value;
                        onDraftsChange(next);
                      }}
                      onKey={(event) => onAmountKey(line, event)}
                      onStep={(step) => onDraftsChange(stepDraft(drafts, line, step))}
                      onMode={(mode) => {
                        onDraftsChange(withDraftMode(drafts, line, mode));
                        setFocusRequest({ lineId: line.id, at: Date.now() });
                      }}
                      onEmpty={() => void saveEmpty(line)}
                      onOk={() =>
                        setChecked((current) => {
                          const next = new Set(current);
                          next.delete(line.id);
                          return next;
                        })
                      }
                      onRecount={() => {
                        setChecked((current) => {
                          const next = new Set(current);
                          next.delete(line.id);
                          return next;
                        });
                        activate(line, withDraftMode(drafts, line, "replace"));
                        setScanMessage({ text: `${line.article_number}: räkna igen och skriv hur många som finns totalt.`, ok: true });
                      }}
                    />
                  );
                })}
              </ul>
            </section>
          );
        })
      )}

      {toSave.length > 0 && (
        <div className="count-save-bar">
          <button
            type="button"
            className="panel-primary-button"
            onClick={() => void saveAll()}
            disabled={busy || problems.length > 0}
          >
            {busy ? "Sparar..." : `Spara räkning (${toSave.length})`}
          </button>
          <button type="button" onClick={() => onDraftsChange({})} disabled={busy}>
            Rensa osparat
          </button>
        </div>
      )}
      {problems.length > 0 && (
        <div className="workshop-warning workshop-form-message">Rätta antalen som är markerade innan du sparar.</div>
      )}

      <div className="count-extra-buttons">
        <button
          type="button"
          className={extra === "found" ? "selected" : ""}
          aria-expanded={extra === "found"}
          onClick={() => setExtra(extra === "found" ? null : "found")}
        >
          Hittat på platsen
        </button>
        <button
          type="button"
          className={extra === "unknown" ? "selected" : ""}
          aria-expanded={extra === "unknown"}
          onClick={() => setExtra(extra === "unknown" ? null : "unknown")}
        >
          Okänd artikel
        </button>
      </div>
      <div hidden={extra !== "found"}>
        <FoundForm
          parts={parts}
          placeId={placeId}
          placeName={placeName(placeId)}
          hideStock={blind}
          preset={foundPreset}
          busy={busy}
          onAdd={async (entry) => {
            await onSave([entry]);
            scanFeedback(true);
            setExtra(null);
            focusScan();
          }}
        />
      </div>
      <div hidden={extra !== "unknown"}>
        <UnknownForm
          places={scope.map((row) => row.location)}
          placeId={placeId}
          preset={unknownPreset}
          open={extra === "unknown"}
          busy={busy}
          onAdd={async (data) => {
            await onUnknown(data);
            scanFeedback(true);
            setScanMessage({ text: `Okänd artikel loggad på ${placeName(data.location_id)}. Fortsätt räkna.`, ok: true });
            setExtra(null);
            focusScan();
          }}
          onCancel={() => {
            setExtra(null);
            focusScan();
          }}
        />
      </div>
    </div>
  );
}

type RowProps = {
  line: StockCountLine;
  // The line being counted (scanned, tapped).
  active: boolean;
  showExpected: boolean;
  draft: string | undefined;
  mode: DraftMode;
  problem: string;
  total: number;
  hasPending: boolean;
  // The deviation prompt after a save, or "".
  note: string;
  busy: boolean;
  inputRef: (input: HTMLInputElement | null) => void;
  onFocus: () => void;
  onText: (text: string) => void;
  onKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  onStep: (step: 1 | -1) => void;
  onMode: (mode: DraftMode) => void;
  onEmpty: () => void;
  onOk: () => void;
  onRecount: () => void;
};

function CountRow({
  line,
  active,
  showExpected,
  draft,
  mode,
  problem,
  total,
  hasPending,
  note,
  busy,
  inputRef,
  onFocus,
  onText,
  onKey,
  onStep,
  onMode,
  onEmpty,
  onOk,
  onRecount,
}: RowProps) {
  const today = todayIso();
  const counted = line.counted !== null;
  const label = `${line.article_number}${line.lot_number ? ` ${line.lot_number}` : ""}`;
  return (
    <li
      className={`count-line ${counted ? "counted" : ""} ${problem ? "has-problem" : ""} ${active ? "scanned" : ""} ${note ? "has-note" : ""}`}
    >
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
        {showExpected && line.expected !== null && <span>Förväntat {formatQuantity(line.expected, line.unit)}</span>}
        {counted ? (
          <span className="count-already">
            Redan räknat: {formatQuantity(line.counted ?? 0, line.unit)}
            {hasPending && <strong> → {formatNumber(total)}</strong>}
          </span>
        ) : (
          <span>
            Ej räknad
            {hasPending && <strong> → {formatNumber(total)}</strong>}
          </span>
        )}
        {counted && (
          <span className="count-mode" role="group" aria-label={`Hur antalet räknas för ${label}`}>
            <button type="button" aria-pressed={mode === "add"} onClick={() => onMode("add")} disabled={busy}>
              + Lägg till
            </button>
            <button type="button" aria-pressed={mode === "replace"} onClick={() => onMode("replace")} disabled={busy}>
              Ersätt totalt
            </button>
          </span>
        )}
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
          ref={inputRef}
          className="panel-select count-amount"
          inputMode={line.whole_units ? "numeric" : "decimal"}
          enterKeyHint="done"
          autoComplete="off"
          value={draftNumber(draft)}
          placeholder={mode === "replace" ? "Totalt" : counted ? "+antal" : "Antal"}
          aria-label={
            mode === "replace"
              ? `Totalt antal för ${label}`
              : counted
                ? `Antal att lägga till för ${label}`
                : `Antal för ${label}`
          }
          aria-invalid={problem !== ""}
          onFocus={onFocus}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKey}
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
          onClick={onEmpty}
          disabled={busy || counted}
          title="Inget finns här: sparas direkt"
        >
          0 st (Tom hylla)
        </button>
      </div>
      {problem && <div className="workshop-warning count-line-problem">{problem}</div>}
      {note && (
        <div className="count-line-note" role="status">
          <span>{note}</span>
          <span className="count-line-note-actions">
            <button type="button" onClick={onOk}>
              Stämmer
            </button>
            <button type="button" onClick={onRecount}>
              Kontrollräkna
            </button>
          </span>
        </div>
      )}
    </li>
  );
}

// The unknown goods logged in this count, for the "Okända" filter.
function UnknownList({ count, onAdd }: { count: StockCountDetail; onAdd: () => void }) {
  return (
    <div className="count-unknown-list">
      {count.unknowns.length === 0 ? (
        <p className="part-picker-hint">Inga okända artiklar loggade.</p>
      ) : (
        <ul className="count-lines">
          {count.unknowns.map((unknown) => (
            <li key={unknown.id} className="count-line counted">
              <div className="count-line-part">
                <strong>{unknown.description}</strong>
                {unknown.code && <span className="part-row-description">Kod {unknown.code}</span>}
              </div>
              <div className="count-line-numbers">
                <span>
                  {formatNumber(unknown.quantity)} på {unknown.location_code}
                </span>
                <span>{unknown.resolution ? (unknown.resolution === "linked" ? "Kopplad" : "Avfärdad") : "Ej hanterad"}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={onAdd}>
        Logga okänd artikel
      </button>
    </div>
  );
}

type FoundProps = {
  parts: Part[];
  placeId: string;
  placeName: string;
  hideStock: boolean;
  // A scanned part to add here; `at` tells two scans of it apart.
  preset: { part: Part; at: number } | null;
  busy: boolean;
  onAdd: (entry: StockCountEntryCreate) => Promise<void>;
};

// Goods of a known part where the count did not expect them: saved at
// once as a line of their own (or added to the part's line here).
function FoundForm({ parts, placeId, placeName, hideStock, preset, busy, onAdd }: FoundProps) {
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
      <p className="part-picker-hint">
        En artikel som inte står i listan på {placeName}: sök, skanna eller skriv numret.
      </p>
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
  places: StockLocation[];
  placeId: string;
  // A scanned code nothing matched; `at` tells two scans of it apart.
  preset: { code: string; at: number } | null;
  open: boolean;
  busy: boolean;
  onAdd: (data: StockCountUnknownCreate) => Promise<void>;
  onCancel: () => void;
};

// Goods that are not in the article register: the code (scanned) or a
// few words, how many and on which shelf, then straight back to counting.
// They change no stock; the one who reviews links them to a part or
// dismisses them.
function UnknownForm({ places, placeId, preset, open, busy, onAdd, onCancel }: UnknownProps) {
  const [description, setDescription] = useState("");
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("1");
  const [place, setPlace] = useState("");
  const [error, setError] = useState("");
  const [presetSeen, setPresetSeen] = useState(preset?.at ?? 0);
  const amountRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  if (preset && preset.at !== presetSeen) {
    setPresetSeen(preset.at);
    setCode(preset.code);
    setAmount("1");
  }
  // Opened: the field to fill first gets the focus (the amount when a
  // scanned code already says what it is).
  const focusFirst = useEffectEvent(() => {
    const target = code.trim() ? amountRef.current : descriptionRef.current;
    target?.focus();
    target?.select();
  });
  // Only on opening and on a new scanned code, not on every key.
  useEffect(() => {
    if (open) focusFirst();
  }, [open, presetSeen]);

  const where = place || placeId;
  // Any unit: decimals are allowed until the goods are linked to a part.
  const quantity = parseQuantity(amount, { whole_units: false }, false);
  const text = description.trim() || (code.trim() ? `Okänd vara med kod ${code.trim()}` : "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!where || !text || quantity === null || busy) return;
    setError("");
    try {
      await onAdd({ location_id: where, description: text, code: code.trim() || null, quantity });
      setDescription("");
      setCode("");
      setAmount("1");
      setPlace("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera varan."));
    }
  }

  return (
    <form className="count-subform" onSubmit={submit}>
      <h3>Okänd artikel</h3>
      <p className="part-picker-hint">
        Något som inte finns i artikelregistret. Koden eller några ord räcker; granskaren kopplar det till en artikel
        eller avfärdar det.
      </p>
      <div className="panel-form-grid">
        <label>
          Kod på förpackningen
          <input
            className="panel-select"
            value={code}
            maxLength={100}
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Beskrivning {code.trim() ? "(valfri)" : ""}
          <input
            ref={descriptionRef}
            className="panel-select"
            value={description}
            maxLength={255}
            onChange={(event) => setDescription(event.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Antal
          <input
            ref={amountRef}
            className="panel-select"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={busy}
            required
          />
        </label>
        <label>
          Hylla
          <select className="panel-select" value={where} onChange={(event) => setPlace(event.target.value)} disabled={busy}>
            {places.map((location) => (
              <option key={location.id} value={location.id}>
                {locationLabel(location)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <div className="document-error workshop-form-message">{error}</div>}
      <div className="count-subform-actions">
        <button type="submit" className="panel-primary-button" disabled={busy || !where || !text || quantity === null}>
          Logga okänd artikel
        </button>
        <button type="button" onClick={onCancel} disabled={busy}>
          Tillbaka till räkningen
        </button>
      </div>
    </form>
  );
}

export default StockCountCounting;
