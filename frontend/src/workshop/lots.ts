// Batches and serial numbers (stock lots) and best-before dates: labels,
// what first-expired-first-out picks, and turning what the user entered
// into the lots a request names. Pure functions, mirroring
// backend/app/workshop/lots.py; tested in tests/lots.test.ts.

import { formatNumber, parseQuantity, roundQuantity } from "./quantities.ts";
import type { Gs1 } from "./gs1.ts";
import type { DocumentLot, LotLine, PartBalance, PartTrackingChange, StockLot, Tracking } from "./types";

export const TRACKING_LABELS: Record<Tracking, string> = {
  none: "Ingen spårning",
  batch: "Batchnummer",
  serial: "Serienummer",
};

// Best-before within this many days is shown as soon.
export const EXPIRY_WARNING_DAYS = 30;

type Tracked = { tracking?: Tracking; tracks_best_before?: boolean };

export function trackingOf(part: Tracked | null | undefined): Tracking {
  return part?.tracking ?? "none";
}

export function isTracked(part: Tracked | null | undefined): boolean {
  return trackingOf(part) !== "none";
}

/** Today as an ISO date in the browser's time zone. */
export function todayIso(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** The ISO date `days` after `iso`. */
export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export type ExpiryState = "expired" | "soon" | "ok" | "none";

export function expiryState(
  bestBefore: string | null | undefined,
  today: string,
  warningDays = EXPIRY_WARNING_DAYS,
): ExpiryState {
  if (!bestBefore) return "none";
  if (bestBefore < today) return "expired";
  if (bestBefore <= addDays(today, warningDays)) return "soon";
  return "ok";
}

/** "bäst före 2027-01-14", "utgånget 2026-11-30", or "". */
export function bestBeforeText(bestBefore: string | null | undefined, today: string): string {
  if (!bestBefore) return "";
  return expiryState(bestBefore, today) === "expired"
    ? `utgånget ${bestBefore}`
    : `bäst före ${bestBefore}`;
}

export type LotHere = { lot: StockLot; quantity: number };

/** The lots with stock (or below zero) at the location, in the order the
 * backend lists them: first expired first. */
export function lotsAt(lots: StockLot[], locationId: string): LotHere[] {
  const here: LotHere[] = [];
  for (const lot of lots) {
    const balance = lot.balances.find((item) => item.location_id === locationId);
    if (balance && balance.quantity !== 0) here.push({ lot, quantity: balance.quantity });
  }
  return here;
}

/**
 * What a withdrawal or transfer without named batches takes, as the backend
 * picks it: lots in stock at the location, first expired first, skipping
 * expired ones; the rest from the last lot picked. Null when no lot can be
 * picked (the batch number must then be given).
 */
export function fefoPick(here: LotHere[], quantity: number, today: string): LotLine[] | null {
  const candidates = here.filter(
    ({ lot, quantity: available }) =>
      available > 0 && (lot.best_before === null || lot.best_before >= today),
  );
  if (candidates.length === 0) return null;
  const picked: LotLine[] = [];
  let remaining = quantity;
  for (const { lot, quantity: available } of candidates) {
    if (remaining <= 0) break;
    const take = roundQuantity(Math.min(available, remaining));
    picked.push({ number: lot.number, quantity: take });
    remaining = roundQuantity(remaining - take);
  }
  if (remaining > 0) {
    const last = picked[picked.length - 1];
    last.quantity = roundQuantity(last.quantity + remaining);
  }
  return picked;
}

/** "DOT4-2611 × 2, DOT4-2703 × 1"; serial numbers without "× 1". */
export function formatLots(lots: (DocumentLot | LotLine)[], tracking: Tracking = "batch"): string {
  return lots
    .map((lot) =>
      tracking === "serial" && lot.quantity === 1 ? lot.number : `${lot.number} × ${formatNumber(lot.quantity)}`,
    )
    .join(", ");
}

/** Serial or batch numbers typed or scanned one per line (or separated by
 * commas or semicolons), trimmed, empty ones left out. */
export function parseNumbers(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The first number that occurs twice, compared without case; or null. */
export function duplicateNumber(numbers: string[]): string | null {
  const seen = new Set<string>();
  for (const number of numbers) {
    const key = number.toUpperCase();
    if (seen.has(key)) return number;
    seen.add(key);
  }
  return null;
}

/** The known lot with this number, compared without case. */
export function findLot(lots: StockLot[], number: string): StockLot | undefined {
  const key = number.trim().toUpperCase();
  return lots.find((lot) => lot.number.toUpperCase() === key);
}

/**
 * What a return of `quantity` gives back, from the lots on the order (as
 * the work order lists them, by number): the last listed first. Null when
 * the order holds less in lots.
 */
export function lotsToReturn(onOrder: DocumentLot[], quantity: number): LotLine[] | null {
  const lines: LotLine[] = [];
  let remaining = quantity;
  for (const lot of [...onOrder].reverse()) {
    if (remaining <= 0) break;
    const take = roundQuantity(Math.min(lot.quantity, remaining));
    if (take > 0) lines.push({ number: lot.number, quantity: take });
    remaining = roundQuantity(remaining - take);
  }
  return remaining > 0 ? null : lines;
}

// -------------------------
// What the user entered in a form
// -------------------------

export type LotMode = "receive" | "take" | "count";

// One form's lot fields. For a batch: `choice` is "" (first expired first,
// when taking), a lot's id, or "other" with `number` typed. For serial
// numbers: those ticked in the list and those typed.
export type LotDraft = {
  choice: string;
  number: string;
  bestBefore: string;
  serials: string[];
  serialText: string;
};

export const EMPTY_LOT_DRAFT: LotDraft = {
  choice: "",
  number: "",
  bestBefore: "",
  serials: [],
  serialText: "",
};

/** The lot fields a scanned GS1 code fills in: its batch (as typed, so a
 * known batch is found by number) or serial number, and best-before date
 * when receiving. Empty for a part without lots. */
export function lotDraftFromGs1(gs1: Gs1, tracking: Tracking, mode: LotMode): LotDraft {
  if (tracking === "serial" && gs1.serial) {
    return { ...EMPTY_LOT_DRAFT, serialText: gs1.serial, bestBefore: mode === "receive" ? gs1.bestBefore ?? "" : "" };
  }
  if (tracking === "batch" && gs1.batch) {
    return {
      ...EMPTY_LOT_DRAFT,
      choice: "other",
      number: gs1.batch,
      bestBefore: mode === "take" ? "" : gs1.bestBefore ?? "",
    };
  }
  return EMPTY_LOT_DRAFT;
}

export type LotRequest = {
  // Null: none named (an untracked part, or batches first expired first).
  lots: LotLine[] | null;
  // For serial numbers, the quantity is their count; otherwise null (the
  // form's own quantity applies).
  quantity: number | null;
  // In Swedish; null when the request can be sent.
  problem: string | null;
};

const OK_UNTRACKED: LotRequest = { lots: null, quantity: null, problem: null };

function serialNumbers(draft: LotDraft): string[] {
  return [...draft.serials, ...parseNumbers(draft.serialText)];
}

/**
 * The lots a receipt, withdrawal, transfer or count names, from the form.
 * `known` are the part's lots (for a known batch's date and for a choice
 * from the list), `quantity` the form's quantity (null while invalid).
 */
export function lotRequest(
  part: Tracked,
  mode: LotMode,
  draft: LotDraft,
  quantity: number | null,
  known: StockLot[],
): LotRequest {
  const tracking = trackingOf(part);
  if (tracking === "none") return OK_UNTRACKED;

  if (tracking === "serial" && mode !== "count") {
    const numbers = serialNumbers(draft);
    if (numbers.length === 0) {
      return { lots: null, quantity: null, problem: "Ange serienumret för varje enhet." };
    }
    const twice = duplicateNumber(numbers);
    if (twice) return { lots: null, quantity: null, problem: `Serienumret ${twice} finns två gånger.` };
    const bestBefore = mode === "receive" && draft.bestBefore ? draft.bestBefore : null;
    const missingDate =
      mode === "receive" &&
      part.tracks_best_before &&
      !bestBefore &&
      numbers.some((number) => !findLot(known, number));
    if (missingDate) return { lots: null, quantity: numbers.length, problem: "Ange bäst före-datum." };
    return {
      lots: numbers.map((number) => ({ number, quantity: 1, ...(bestBefore ? { best_before: bestBefore } : {}) })),
      quantity: numbers.length,
      problem: null,
    };
  }

  // A batch (or, when counting, one batch or serial number).
  const chosen = draft.choice && draft.choice !== "other" ? known.find((lot) => lot.id === draft.choice) : undefined;
  const number = chosen ? chosen.number : draft.choice === "other" || mode !== "take" ? draft.number.trim() : "";
  const label = tracking === "serial" ? "serienumret" : "batchnumret";
  if (!number) {
    if (mode === "take") return { lots: null, quantity: null, problem: null };
    return { lots: null, quantity: null, problem: `Ange ${label}.` };
  }
  const existing = chosen ?? findLot(known, number);
  const bestBefore = draft.bestBefore || null;
  // A new lot needs its date; a known one keeps (or is given) its own.
  if (mode !== "take" && part.tracks_best_before && !bestBefore && !existing) {
    return { lots: null, quantity: null, problem: "Ange bäst före-datum." };
  }
  if (existing?.best_before && bestBefore && bestBefore !== existing.best_before) {
    return {
      lots: null,
      quantity: null,
      problem: `${existing.number} har redan bäst före ${existing.best_before}.`,
    };
  }
  if (mode === "count") {
    // A count names its lot separately (lot_number), not as lines.
    return { lots: [{ number, quantity: quantity ?? 0, best_before: bestBefore }], quantity: null, problem: null };
  }
  if (quantity === null) return { lots: null, quantity: null, problem: null };
  return {
    lots: [{ number, quantity, ...(bestBefore && !existing?.best_before ? { best_before: bestBefore } : {}) }],
    quantity: null,
    problem: null,
  };
}

// -------------------------
// Changing how a part is traced (POST /workshop/parts/{id}/tracking)
// -------------------------

// One batch of the stock at a location, when a part gets batch numbers.
export type TrackingRow = { locationId: string; number: string; quantity: string; bestBefore: string };

export type TrackingForm = {
  tracking: Tracking;
  bestBefore: boolean;
  // Batch numbers: the lots of the stock at each location.
  rows: TrackingRow[];
  // Serial numbers: those at each location, as typed (one per line).
  serials: Record<string, string>;
  // Serial numbers: their best-before date, when the part tracks one.
  serialBestBefore: string;
};

type TrackedPart = Tracked & {
  unit: string;
  whole_units: boolean;
  stock_quantity: number;
  stock_balances: PartBalance[];
};

/** The form as it starts: one batch per location with stock. */
export function trackingForm(part: TrackedPart, tracking: Tracking): TrackingForm {
  return {
    tracking,
    bestBefore: tracking !== "none" && (part.tracks_best_before ?? false),
    rows: part.stock_balances
      .filter((balance) => balance.quantity > 0)
      .map((balance) => ({
        locationId: balance.location_id,
        number: "",
        quantity: String(balance.quantity).replace(".", ","),
        bestBefore: "",
      })),
    serials: {},
    serialBestBefore: "",
  };
}

/**
 * The request for the form, or what is wrong with it in Swedish. From no
 * tracking, the lots must add up to the stock at every location; back to
 * no tracking the lots are merged; between batch and serial numbers the
 * part must have no stock in lots (`lotStock`, the sum of its lots).
 */
export function trackingRequest(
  part: TrackedPart,
  form: TrackingForm,
  lotStock: number,
): { request: PartTrackingChange | null; problem: string | null } {
  const current = trackingOf(part);
  const refuse = (problem: string) => ({ request: null, problem });
  if (form.tracking === current) return refuse("Välj en annan spårning.");
  if (part.stock_balances.some((balance) => balance.quantity < 0 || balance.needs_count)) {
    return refuse("Räkna artikeln först: saldot på en plats är under noll eller flaggat för inventering.");
  }
  if (form.tracking === "none") {
    return { request: { tracking: "none", tracks_best_before: false, lots: [] }, problem: null };
  }
  if (current !== "none") {
    if (lotStock !== 0) {
      return refuse("Batch- och serienummer kan bara bytas när artikeln saknar saldo i batcher eller serienummer.");
    }
    return { request: { tracking: form.tracking, tracks_best_before: form.bestBefore, lots: [] }, problem: null };
  }
  if (form.tracking === "serial" && !part.whole_units) {
    return refuse("En artikel med serienummer räknas i hela enheter. Ändra enheten först.");
  }

  const stocked = part.stock_balances.filter((balance) => balance.quantity > 0);
  const lots: PartTrackingChange["lots"] = [];
  if (form.tracking === "serial") {
    const bestBefore = form.bestBefore ? form.serialBestBefore : "";
    if (form.bestBefore && !bestBefore && stocked.length > 0) return refuse("Ange bäst före-datum.");
    for (const balance of stocked) {
      const numbers = parseNumbers(form.serials[balance.location_id] ?? "");
      if (numbers.length !== balance.quantity) {
        return refuse(
          `Ange ${formatNumber(balance.quantity)} serienummer på ${balance.location_code} (nu ${numbers.length}).`,
        );
      }
      for (const number of numbers) {
        lots.push({ location_id: balance.location_id, number, quantity: 1, best_before: bestBefore || null });
      }
    }
    const twice = duplicateNumber(lots.map((line) => line.number));
    if (twice) return refuse(`Serienumret ${twice} finns två gånger.`);
  } else {
    for (const row of form.rows) {
      const number = row.number.trim();
      const quantity = parseQuantity(row.quantity, part);
      if (!number) return refuse("Ange batchnummer på varje rad.");
      if (quantity === null) return refuse(`Ange antalet för ${number}.`);
      if (form.bestBefore && !row.bestBefore) return refuse(`Ange bäst före-datum för ${number}.`);
      lots.push({
        location_id: row.locationId,
        number,
        quantity,
        best_before: row.bestBefore || null,
      });
    }
    for (const balance of stocked) {
      const sum = roundQuantity(
        lots.filter((line) => line.location_id === balance.location_id).reduce((total, line) => total + line.quantity, 0),
      );
      if (sum !== balance.quantity) {
        return refuse(
          `Batcherna på ${balance.location_code} ska tillsammans bli saldot där, ${formatNumber(balance.quantity)} ${part.unit} (nu ${formatNumber(sum)}).`,
        );
      }
    }
    const elsewhere = lots.find((line) => !stocked.some((balance) => balance.location_id === line.location_id));
    if (elsewhere) return refuse(`${elsewhere.number} ligger på en plats utan saldo.`);
  }
  return { request: { tracking: form.tracking, tracks_best_before: form.bestBefore, lots }, problem: null };
}
