// Stock counts (inventeringar): labels, the counting view's unsaved
// entries, and what the review shows. Pure functions, tested in
// tests/stockCounts.test.ts.
import type {
  CountReason,
  StockCountDetail,
  StockCountEntryCreate,
  StockCountKind,
  StockCountLine,
  StockCountStatus,
  StockCountSummary,
} from "../shared/types";
// The .ts extension lets `node --test` load this module directly.
import { formatNumber, formatSigned, parseQuantity, roundQuantity } from "../shared/quantities.ts";

export const COUNT_KIND_LABELS: Record<StockCountKind, string> = {
  full: "Hel inventering",
  rolling: "Rullande inventering",
  flagged: "Flaggade artiklar",
};

export const COUNT_KIND_HINTS: Record<StockCountKind, string> = {
  full: "Allt som har saldo eller är flaggat på platsen och platserna i den.",
  rolling: "De artiklar som räknades för längst sedan, eller aldrig.",
  flagged: "Bara saldon som är flaggade för inventering, t.ex. efter uttag under noll.",
};

export const COUNT_STATUS_LABELS: Record<StockCountStatus, string> = {
  counting: "Räknas",
  review: "Granskas",
  approved: "Godkänd",
  cancelled: "Avbruten",
};

export const COUNT_REASON_LABELS: Record<CountReason, string> = {
  damaged: "Skadad",
  expired: "Utgånget datum",
  shrinkage: "Svinn",
  misplaced: "Fel plats",
  registration_error: "Registreringsfel",
  found: "Hittad",
  other: "Annat",
};

// Limits of the backend's StockCountCreate.parts.
export const DEFAULT_ROLLING_PARTS = 20;
export const MAX_ROLLING_PARTS = 500;

export function defaultCountName(kind: StockCountKind, today: string): string {
  const prefix = kind === "full" ? "Inventering" : COUNT_KIND_LABELS[kind];
  return `${prefix} ${today}`;
}

/** "4 av 10 räknade". */
export function progressText(count: Pick<StockCountSummary, "line_count" | "counted_count">): string {
  return `${count.counted_count} av ${count.line_count} räknade`;
}

// -------------------------
// Counting
// -------------------------

/** What has been counted but not saved yet: line id -> amount to add to
 * the line (negative corrects; 0 records "none there"). */
export type PendingCounts = Readonly<Record<string, number>>;

type CountedLine = Pick<StockCountLine, "id" | "counted" | "tracking" | "whole_units">;

/** The line's counted total once the pending amount is saved. */
export function totalWithPending(line: CountedLine, pending: PendingCounts): number {
  return roundQuantity((line.counted ?? 0) + (pending[line.id] ?? 0));
}

/** Why the pending amount cannot be saved, in Swedish, or "". */
export function pendingProblem(line: CountedLine, pending: PendingCounts): string {
  const amount = pending[line.id];
  if (amount === undefined) return "";
  if (line.whole_units && !Number.isInteger(amount)) return "Artikeln räknas i hela enheter.";
  const total = totalWithPending(line, pending);
  if (total < 0) return "Det räknade kan inte bli mindre än noll.";
  if (line.tracking === "serial" && total > 1) return "Ett serienummer är en enhet: räkna 1 om det finns, annars 0.";
  return "";
}

/** What is typed in a line's field, by line id: the amount to add. */
export type CountDrafts = Readonly<Record<string, string>>;

/** A typed amount: "3", "2,5", "-1" (a correction). Null when empty or
 * not a quantity of the line's part. */
export function parseCount(text: string, line: Pick<StockCountLine, "whole_units">): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const negative = trimmed.startsWith("-") || trimmed.startsWith("\u2212");
  const value = parseQuantity(negative ? trimmed.slice(1) : trimmed, line, true);
  if (value === null) return null;
  return negative && value !== 0 ? -value : value;
}

/** 2.5 -> "2,5", as typed. */
export function draftText(value: number): string {
  return String(roundQuantity(value)).replace(".", ",");
}

/** The valid typed amounts, as pending counts. */
export function pendingFromDrafts(drafts: CountDrafts, lines: CountedLine[]): PendingCounts {
  const pending: Record<string, number> = {};
  for (const line of lines) {
    const text = drafts[line.id];
    if (text === undefined) continue;
    const value = draftAmount(text, line);
    if (value !== null) pending[line.id] = value;
  }
  return pending;
}

/** Why the typed amount cannot be saved, in Swedish, or "". */
export function draftProblem(drafts: CountDrafts, line: CountedLine): string {
  const text = drafts[line.id];
  if (text === undefined || text.trim() === "") return "";
  if (isReplace(text)) {
    const rest = replaceNumber(text);
    if (rest === "") return "";
    if (rest.startsWith("-") || rest.startsWith("\u2212")) return "Ange hur många som finns totalt, minst 0.";
  }
  const value = draftAmount(text, line);
  if (value === null) {
    return line.whole_units ? "Ange ett heltal." : "Ange ett tal med högst tre decimaler.";
  }
  return pendingProblem(line, { [line.id]: value });
}

/** One more (or one less) of the line, never below zero in total nor
 * above one for a serial number. */
export function stepDraft(drafts: CountDrafts, line: CountedLine, step: 1 | -1): CountDrafts {
  return shiftDraft(drafts, line, step);
}

// `amount` more (or less) of what is typed. In "replace" mode the typed
// total moves (starting from what is counted); otherwise the amount to add.
function shiftDraft(drafts: CountDrafts, line: CountedLine, amount: number): CountDrafts {
  const text = drafts[line.id] ?? "";
  if (isReplace(text)) {
    const current = parseQuantity(replaceNumber(text), line, true) ?? line.counted ?? 0;
    const next = roundQuantity(current + amount);
    if (next < 0 || (line.tracking === "serial" && next > 1)) return drafts;
    return { ...drafts, [line.id]: REPLACE_PREFIX + draftText(next) };
  }
  const current = parseCount(text, line) ?? 0;
  const next = roundQuantity(current + amount);
  const total = roundQuantity((line.counted ?? 0) + next);
  if (total < 0 || (line.tracking === "serial" && total > 1)) return drafts;
  return { ...drafts, [line.id]: draftText(next) };
}

/** "None here": a line not counted yet is recorded as zero. */
export function noneDraft(drafts: CountDrafts, line: CountedLine): CountDrafts {
  if (line.counted !== null) return drafts;
  return { ...drafts, [line.id]: "0" };
}

/** The entries to save, in the order of `lines`. A zero is saved only for
 * a line not counted yet: on a counted line it adds nothing. */
export function pendingEntries(lines: CountedLine[], pending: PendingCounts): StockCountEntryCreate[] {
  return lines.flatMap((line) => {
    const amount = pending[line.id];
    return amount !== undefined && (amount !== 0 || line.counted === null) ? [{ line_id: line.id, quantity: amount }] : [];
  });
}

/** The typed amounts of the lines just saved, removed. */
export function withoutSaved(drafts: CountDrafts, savedLineIds: Iterable<string>): CountDrafts {
  const next = { ...drafts };
  for (const id of savedLineIds) delete next[id];
  return next;
}

export type CountLocation = {
  location_id: string;
  location_code: string;
  lines: number;
  counted: number;
};

/** The locations of a count's lines, by code, with how many lines are
 * counted at each. */
export function countLocations(
  lines: Pick<StockCountLine, "location_id" | "location_code" | "counted">[],
): CountLocation[] {
  const byId = new Map<string, CountLocation>();
  for (const line of lines) {
    const place = byId.get(line.location_id) ?? {
      location_id: line.location_id,
      location_code: line.location_code,
      lines: 0,
      counted: 0,
    };
    place.lines += 1;
    if (line.counted !== null) place.counted += 1;
    byId.set(line.location_id, place);
  }
  return [...byId.values()].sort((a, b) => naturalCompare(a.location_code, b.location_code));
}

/** The lines at a location: not counted first, then by article and lot. */
export function linesAt<T extends Pick<StockCountLine, "location_id" | "counted" | "article_number" | "lot_number">>(
  lines: T[],
  locationId: string,
): T[] {
  return lines
    .filter((line) => line.location_id === locationId)
    .sort(
      (a, b) =>
        Number(a.counted !== null) - Number(b.counted !== null) ||
        a.article_number.localeCompare(b.article_number, "sv") ||
        (a.lot_number ?? "").localeCompare(b.lot_number ?? "", "sv"),
    );
}

/** Replace the lines the server returned after a save; new ones (goods
 * found) are added. */
export function mergeLines(lines: StockCountLine[], saved: StockCountLine[]): StockCountLine[] {
  const byId = new Map(saved.map((line) => [line.id, line]));
  const merged = lines.map((line) => byId.get(line.id) ?? line);
  const known = new Set(lines.map((line) => line.id));
  return [...merged, ...saved.filter((line) => !known.has(line.id))];
}

/** The count after a save returned these lines: progress, total value
 * and "you counted" follow. */
export function withSavedLines(count: StockCountDetail, saved: StockCountLine[]): StockCountDetail {
  const lines = mergeLines(count.lines, saved);
  const value = lines.reduce((sum, line) => sum + Number(line.difference_value ?? 0), 0);
  return {
    ...count,
    lines,
    line_count: lines.length,
    counted_count: lines.filter((line) => line.counted !== null).length,
    counted_by_you: true,
    difference_value: count.shows_expected ? value.toFixed(2) : null,
  };
}

/** The count with what was counted on the phone and waits to be sent
 * (`added`, by line) on top, so the counter sees it while offline. */
export function withQueuedCounts(count: StockCountDetail, added: ReadonlyMap<string, number>): StockCountDetail {
  if (added.size === 0) return count;
  const lines = count.lines.map((line) => {
    const extra = added.get(line.id);
    if (extra === undefined) return line;
    const counted = roundQuantity((line.counted ?? 0) + extra);
    return { ...line, counted, difference: line.expected === null ? line.difference : roundQuantity(counted - line.expected) };
  });
  return {
    ...count,
    lines,
    counted_count: lines.filter((line) => line.counted !== null).length,
    counted_by_you: true,
  };
}

// -------------------------
// Review
// -------------------------

/** The emails of who counted the line in its current round. */
export function countedBy(line: Pick<StockCountLine, "round" | "entries">): string[] {
  return [...new Set(line.entries.filter((entry) => entry.round === line.round).map((entry) => entry.user_email))];
}

export function hasDifference(line: Pick<StockCountLine, "difference">): boolean {
  return line.difference !== null && line.difference !== 0;
}

/** -240.5 -> "-240,50 kr", 12 -> "+12,00 kr". */
export function formatValue(value: string | number): string {
  const amount = Number(value);
  const text = Math.abs(amount).toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (amount < 0) return `-${text} kr`;
  return amount > 0 ? `+${text} kr` : `${text} kr`;
}

type Reviewed = Pick<
  StockCountDetail,
  "status" | "counted_by_you" | "open_unknown_count" | "line_count" | "counted_count"
>;

/** Why the caller cannot approve the count now, in Swedish; "" if they
 * can. The backend checks the same, and more (stock counted again
 * elsewhere since). */
export function approvalBlock(count: Reviewed, mayApprove: boolean): string {
  if (!mayApprove) return "Bara en administratör kan godkänna en inventering.";
  if (count.status !== "review") return "Inventeringen är inte skickad till granskning.";
  if (count.counted_by_you) return "Du har räknat i inventeringen. Någon annan måste godkänna den.";
  if (count.open_unknown_count > 0) {
    return `${count.open_unknown_count} okända varor är inte kopplade till en artikel eller avfärdade.`;
  }
  const uncounted = count.line_count - count.counted_count;
  if (uncounted > 0) return `${uncounted} rader är inte räknade.`;
  return "";
}

/** The confirmation before approval: what changes in stock. */
export function approvalConfirmation(
  count: Pick<StockCountDetail, "name" | "lines" | "difference_value">,
): string {
  const adjusted = count.lines.filter(hasDifference).length;
  const value =
    count.difference_value !== null && Number(count.difference_value) !== 0
      ? ` Värdet av differenserna är ${formatValue(count.difference_value)} (inköpspris).`
      : "";
  const change =
    adjusted === 0
      ? "Inga saldon ändras."
      : `${adjusted} ${adjusted === 1 ? "saldo" : "saldon"} justeras i lagret.${value}`;
  return `Godkänn ${count.name}? ${change} Flaggor för inventering tas bort på det som räknats. Beslutet kan inte ångras.`;
}

/** "-2 sedan räkningen" for stock moved while the line was counted, or "". */
export function movedSinceText(line: Pick<StockCountLine, "moved_since" | "unit">): string {
  if (!line.moved_since) return "";
  const sign = line.moved_since > 0 ? "+" : "";
  return `${sign}${formatNumber(line.moved_since)} ${line.unit} flyttat sedan räkningen`;
}

/** The locations a count covers: `rootId` and every location in it, or
 * all of them. */
export function locationsInScope<T extends { id: string; parent_id: string | null }>(
  locations: T[],
  rootId: string | null,
): T[] {
  if (rootId === null) return locations;
  const inScope = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const location of locations) {
      if (location.parent_id !== null && inScope.has(location.parent_id) && !inScope.has(location.id)) {
        inScope.add(location.id);
        grew = true;
      }
    }
  }
  return locations.filter((location) => inScope.has(location.id));
}

/** `amount` more of the line (a scanned package can hold several), with
 * the same limits as stepDraft. */
export function addToDraft(drafts: CountDrafts, line: CountedLine, amount: number): CountDrafts {
  return shiftDraft(drafts, line, amount);
}

type ScanPart = {
  id: string;
  article_number: string;
  aliases?: string[];
  barcodes: { code: string; factor: number }[];
};
type ScanLine = Pick<StockCountLine, "id" | "part_id" | "location_id" | "tracking">;

export type ScanResult =
  // A shelf (or van) label: count there.
  | { kind: "place"; locationId: string }
  // A part with one line here: add the package's units to it.
  | { kind: "line"; lineId: string; amount: number }
  // A part with several batches here: the counter picks the line.
  | { kind: "lots"; partId: string }
  // A part the count expects elsewhere, or nowhere.
  | { kind: "elsewhere"; partId: string; locationIds: string[] }
  | { kind: "not-here"; partId: string }
  | { kind: "unknown" };

const scanKey = (value: string) => value.trim().toUpperCase().replace(/\s+/g, "");

/**
 * What a scanned or typed code is while counting at `placeId`: a location
 * label (its code) or a part (barcode, article number or alias). Location
 * codes win, since shelves are labelled with them.
 */
export function resolveScan(
  code: string,
  placeId: string,
  places: { id: string; code: string }[],
  lines: ScanLine[],
  parts: ScanPart[],
): ScanResult {
  const key = scanKey(code);
  if (!key) return { kind: "unknown" };
  const place = places.find((item) => scanKey(item.code) === key);
  if (place) return { kind: "place", locationId: place.id };

  let amount = 1;
  let part = parts.find((item) =>
    item.barcodes.some((barcode) => {
      if (scanKey(barcode.code) !== key) return false;
      amount = barcode.factor;
      return true;
    }),
  );
  part ??= parts.find(
    (item) => scanKey(item.article_number) === key || (item.aliases ?? []).some((alias) => scanKey(alias) === key),
  );
  if (!part) return { kind: "unknown" };

  const here = lines.filter((line) => line.part_id === part.id && line.location_id === placeId);
  if (here.length === 1 && here[0]) {
    return here[0].tracking === "none" ? { kind: "line", lineId: here[0].id, amount } : { kind: "lots", partId: part.id };
  }
  if (here.length > 1) return { kind: "lots", partId: part.id };
  const elsewhere = [...new Set(lines.filter((line) => line.part_id === part.id).map((line) => line.location_id))];
  return elsewhere.length ? { kind: "elsewhere", partId: part.id, locationIds: elsewhere } : { kind: "not-here", partId: part.id };
}

// -------------------------
// Counting on the floor: add or replace, blind counting, walk order
// -------------------------

/** A typed amount starting with this is the new total ("Ersätt totalt"),
 * not an amount to add. Kept in the draft text so the drafts stay plain
 * strings (and survive like the rest). */
export const REPLACE_PREFIX = "=";

export type DraftMode = "add" | "replace";

const isReplace = (text: string) => text.trimStart().startsWith(REPLACE_PREFIX);
const replaceNumber = (text: string) => text.trimStart().slice(REPLACE_PREFIX.length).trim();

/** "add" (the default: a second box of the same part adds to the count)
 * or "replace" (what is typed is the total). */
export function draftMode(drafts: CountDrafts, lineId: string): DraftMode {
  return isReplace(drafts[lineId] ?? "") ? "replace" : "add";
}

/** The number shown in the field, without the mode. */
export function draftNumber(text: string | undefined): string {
  if (text === undefined) return "";
  return isReplace(text) ? replaceNumber(text) : text;
}

/** The draft text for `number` typed in `mode`. */
export function draftFor(mode: DraftMode, number: string): string {
  return mode === "replace" ? REPLACE_PREFIX + number : number;
}

/** Switches a line between adding and replacing, keeping what is typed.
 * A line not counted yet has nothing to replace, so it stays "add". */
export function withDraftMode(drafts: CountDrafts, line: CountedLine, mode: DraftMode): CountDrafts {
  if (mode === "replace" && line.counted === null) return drafts;
  const text = draftFor(mode, draftNumber(drafts[line.id]));
  if (text === "") {
    const next = { ...drafts };
    delete next[line.id];
    return next;
  }
  return { ...drafts, [line.id]: text };
}

/** The amount to add to the line for a typed draft: the amount itself,
 * or in "replace" mode the new total minus what is counted. Null when
 * nothing valid is typed. */
export function draftAmount(text: string, line: CountedLine): number | null {
  if (!isReplace(text)) return parseCount(text, line);
  const rest = replaceNumber(text);
  if (rest === "" || rest.startsWith("-") || rest.startsWith("\u2212")) return null;
  const total = parseQuantity(rest, line, true);
  return total === null ? null : roundQuantity(total - (line.counted ?? 0));
}

/** The entry that saves one line's draft (Enter on the line), or null
 * when nothing would change. */
export function lineEntry(drafts: CountDrafts, line: CountedLine): StockCountEntryCreate | null {
  if (draftProblem(drafts, line) !== "") return null;
  return pendingEntries([line], pendingFromDrafts(drafts, [line]))[0] ?? null;
}

type Deviating = Pick<StockCountLine, "counted" | "expected" | "difference" | "unit">;

/** Counted minus expected, when both are known. */
export function deviation(line: Deviating): number | null {
  if (line.counted === null || line.expected === null) return null;
  return line.difference ?? roundQuantity(line.counted - line.expected);
}

/** The prompt shown on a line just saved when it differs noticeably from
 * the stock, or "". Counting blind, every difference is worth a second
 * look (the counter did not see the stock); otherwise one of at least a
 * tenth of the stock, and at least one unit. */
export function deviationNote(line: Deviating, blind: boolean): string {
  const diff = deviation(line);
  if (diff === null || diff === 0) return "";
  const noticeable = blind || Math.abs(diff) >= Math.max(1, Math.abs(line.expected ?? 0) * 0.1);
  if (!noticeable) return "";
  return `Avvikelse: ${formatSigned(diff)} ${line.unit} mot saldo – stämmer det eller vill du kontrollräkna?`;
}

/** Codes like A2 before A10: numbers in a code are read as numbers. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "sv", { numeric: true, sensitivity: "base" });
}

type Walked = Pick<StockCountLine, "location_code" | "article_number" | "part_name" | "lot_number">;

/** The order to walk the warehouse in: by shelf (bin) code, then article
 * number, name and lot. */
export function walkOrder<T extends Walked>(lines: T[]): T[] {
  return [...lines].sort(
    (a, b) =>
      naturalCompare(a.location_code, b.location_code) ||
      naturalCompare(a.article_number, b.article_number) ||
      a.part_name.localeCompare(b.part_name, "sv") ||
      naturalCompare(a.lot_number ?? "", b.lot_number ?? ""),
  );
}

export type CountSort = "shelf" | "name" | "deviation";

export const COUNT_SORT_LABELS: Record<CountSort, string> = {
  shelf: "Hyllordning",
  name: "Artikelnamn",
  deviation: "Störst avvikelse",
};

type Sorted = Walked & Pick<StockCountLine, "counted" | "difference" | "difference_value">;

/** The list in the order picked: the walk through the shelves (default),
 * by article name, or the largest deviation first (by value where the
 * value is known, else by quantity; uncounted and matching lines last, in
 * walk order). Counting blind, deviations are not known yet. */
export function sortLines<T extends Sorted>(lines: T[], sort: CountSort): T[] {
  const walked = walkOrder(lines);
  if (sort === "shelf") return walked;
  if (sort === "name") {
    return [...walked].sort(
      (a, b) => a.part_name.localeCompare(b.part_name, "sv") || naturalCompare(a.article_number, b.article_number),
    );
  }
  const size = (line: T) => (line.counted === null || !line.difference ? 0 : Math.abs(line.difference));
  const value = (line: T) => (line.difference_value === null || size(line) === 0 ? 0 : Math.abs(Number(line.difference_value)));
  return [...walked].sort((a, b) => value(b) - value(a) || size(b) - size(a));
}

type Counted = Pick<StockCountLine, "round" | "counted" | "entries">;

/** Who else has counted the line this round, as first names: two people
 * counting the same shelf would add up the same boxes twice. */
export function otherCounters(line: Counted, userId: string, name: (email: string) => string): string[] {
  const names = new Set<string>();
  for (const entry of line.entries) {
    if (entry.round === line.round && entry.user_id !== userId) names.add(name(entry.user_email));
  }
  return [...names];
}

/** "Snabbläge": every scan counts one more and is saved at once. A choice
 * per device, like the blind count. */
export const QUICK_SCAN_KEY = "faltkoll.count.quickScan";

export function readQuickScan(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(QUICK_SCAN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeQuickScan(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, on: boolean): void {
  try {
    if (on) storage?.setItem(QUICK_SCAN_KEY, "1");
    else storage?.removeItem(QUICK_SCAN_KEY);
  } catch {
    // Private mode or full storage: the choice lasts for this visit.
  }
}

export type CountFilter = "all" | "uncounted" | "deviations" | "unknowns";

export const COUNT_FILTER_LABELS: Record<CountFilter, string> = {
  all: "Alla",
  uncounted: "Oräknade",
  deviations: "Avvikelser",
  unknowns: "Okända",
};

type Filtered = Pick<StockCountLine, "id" | "counted" | "difference" | "found">;

/** Counted and not what the system expected, or found where it was not
 * expected. */
export function isDeviation(line: Filtered): boolean {
  return line.counted !== null && (line.found || hasDifference(line));
}

/** The lines the filter shows. `keep` (the lines worked on since the
 * filter was picked) stay, so a line does not vanish under the thumb the
 * moment it is saved. "Okända" shows no lines: it lists the unknown goods. */
export function filterLines<T extends Filtered>(lines: T[], filter: CountFilter, keep: ReadonlySet<string> = new Set()): T[] {
  if (filter === "unknowns") return [];
  if (filter === "all") return lines;
  const test = filter === "uncounted" ? (line: T) => line.counted === null : isDeviation;
  return lines.filter((line) => test(line) || keep.has(line.id));
}

/** How many each filter shows, for the chips. */
export function filterCounts(
  count: { lines: Filtered[]; unknowns: unknown[] },
): Record<CountFilter, number> {
  return {
    all: count.lines.length,
    uncounted: count.lines.filter((line) => line.counted === null).length,
    deviations: count.lines.filter(isDeviation).length,
    unknowns: count.unknowns.length,
  };
}

/** Lines in walk order, split where the shelf changes. */
export function groupByPlace<T extends Pick<StockCountLine, "location_id" | "location_code">>(
  lines: T[],
): { location_id: string; location_code: string; lines: T[] }[] {
  const groups: { location_id: string; location_code: string; lines: T[] }[] = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    if (last && last.location_id === line.location_id) last.lines.push(line);
    else groups.push({ location_id: line.location_id, location_code: line.location_code, lines: [line] });
  }
  return groups;
}

/** "Räknade 4 av 10" and the share counted, 0–1. */
export function countedProgress(count: Pick<StockCountSummary, "line_count" | "counted_count">): {
  text: string;
  share: number;
} {
  return {
    text: `Räknade ${count.counted_count} av ${count.line_count}`,
    share: count.line_count === 0 ? 0 : count.counted_count / count.line_count,
  };
}
