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
import { formatNumber, parseQuantity, roundQuantity } from "../shared/quantities.ts";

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
    const value = parseCount(text, line);
    if (value !== null) pending[line.id] = value;
  }
  return pending;
}

/** Why the typed amount cannot be saved, in Swedish, or "". */
export function draftProblem(drafts: CountDrafts, line: CountedLine): string {
  const text = drafts[line.id];
  if (text === undefined || text.trim() === "") return "";
  const value = parseCount(text, line);
  if (value === null) {
    return line.whole_units ? "Ange ett heltal." : "Ange ett tal med högst tre decimaler.";
  }
  return pendingProblem(line, { [line.id]: value });
}

/** One more (or one less) of the line, never below zero in total nor
 * above one for a serial number. */
export function stepDraft(drafts: CountDrafts, line: CountedLine, step: 1 | -1): CountDrafts {
  const current = parseCount(drafts[line.id] ?? "", line) ?? 0;
  const next = roundQuantity(current + step);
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
  return [...byId.values()].sort((a, b) => a.location_code.localeCompare(b.location_code, "sv"));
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
  const current = parseCount(drafts[line.id] ?? "", line) ?? 0;
  const next = roundQuantity(current + amount);
  const total = roundQuantity((line.counted ?? 0) + next);
  if (total < 0 || (line.tracking === "serial" && total > 1)) return drafts;
  return { ...drafts, [line.id]: draftText(next) };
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
