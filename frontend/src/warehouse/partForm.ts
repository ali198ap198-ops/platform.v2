// The part form (create and edit): what the user typed, checked and turned
// into the request the backend expects. Pure functions, tested in
// tests/partForm.test.ts.

import { parseQuantity } from "../shared/quantities.ts";
import type { Part, PartCreate, PartUpdate, Tracking } from "../shared/types";

// Largest price the backend's numeric(10, 2) columns hold.
const MAX_PRICE = 99_999_999.99;

// Units offered in the form; any other short text is allowed too.
export const COMMON_UNITS = ["st", "l", "m", "kg", "par", "sats", "förp"];

export type PartDraft = {
  name: string;
  description: string;
  unit: string;
  // Sold in parts of a unit (litres, metres): three decimals allowed.
  decimals: boolean;
  unitPrice: string;
  purchasePrice: string;
  minLevel: string;
  // The part's location (its shelf); "" for the company's default.
  locationId: string;
  // Set when the part is created; changed later on the part card
  // (POST /parts/{id}/tracking), never with the rest of the draft.
  tracking: Tracking;
  // Lots carry a best-before date (only with batch or serial numbers).
  bestBefore: boolean;
};

export const EMPTY_DRAFT: PartDraft = {
  name: "",
  description: "",
  unit: "st",
  decimals: false,
  unitPrice: "0",
  purchasePrice: "",
  minLevel: "",
  locationId: "",
  tracking: "none",
  bestBefore: false,
};

export function draftFromPart(part: Part): PartDraft {
  return {
    name: part.name,
    description: part.description ?? "",
    unit: part.unit,
    decimals: !part.whole_units,
    unitPrice: part.unit_price.replace(".", ","),
    purchasePrice: part.purchase_price?.replace(".", ",") ?? "",
    minLevel: part.min_level === null ? "" : String(part.min_level).replace(".", ","),
    locationId: part.default_location_id ?? "",
    tracking: part.tracking ?? "none",
    bestBefore: part.tracks_best_before ?? false,
  };
}

/** "12,5" -> "12.50"; "" -> null; anything else -> undefined (invalid). */
export function parsePrice(text: string): string | null | undefined {
  const cleaned = text.trim().replace(/\s/g, "").replace(",", ".");
  if (cleaned === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return value > MAX_PRICE ? undefined : value.toFixed(2);
}

function unitInfo(draft: PartDraft) {
  return { unit: draft.unit.trim() || "st", whole_units: !draft.decimals };
}

/** What is wrong with the draft, in Swedish; empty when it can be saved. */
export function draftProblems(draft: PartDraft): string[] {
  const problems: string[] = [];
  if (!draft.name.trim()) problems.push("Ange ett namn.");
  const unit = draft.unit.trim();
  if (!unit || unit.length > 10) problems.push("Ange en enhet med högst 10 tecken, t.ex. st eller l.");
  if (parsePrice(draft.unitPrice) == null) problems.push("Försäljningspriset ska vara ett belopp, t.ex. 245 eller 79,50.");
  if (parsePrice(draft.purchasePrice) === undefined) {
    problems.push("Inköpspriset ska vara ett belopp eller tomt.");
  }
  if (draft.minLevel.trim() && parseQuantity(draft.minLevel, unitInfo(draft), true) === null) {
    problems.push(
      draft.decimals
        ? "Miniminivån ska vara ett tal med högst tre decimaler, eller tom."
        : "Miniminivån ska vara ett heltal, eller tom.",
    );
  }
  if (draft.tracking === "serial" && draft.decimals) {
    problems.push("En artikel med serienummer räknas i hela enheter.");
  }
  return problems;
}

function minLevel(draft: PartDraft): number | null {
  return draft.minLevel.trim() ? parseQuantity(draft.minLevel, unitInfo(draft), true) : null;
}

/** The create request, or null while the draft or the numbers are invalid. */
export function partCreate(
  draft: PartDraft,
  articleNumber: string,
  initialStock: string,
): PartCreate | null {
  const stock = initialStock.trim() === "" ? 0 : parseQuantity(initialStock, unitInfo(draft), true);
  const price = parsePrice(draft.unitPrice);
  if (!articleNumber.trim() || stock === null || price == null || draftProblems(draft).length > 0) {
    return null;
  }
  // A tracked part's stock comes in with receipts that name the lots.
  if (draft.tracking !== "none" && stock !== 0) return null;
  return {
    article_number: articleNumber.trim(),
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    initial_stock: stock,
    unit: draft.unit.trim(),
    whole_units: !draft.decimals,
    unit_price: price,
    purchase_price: parsePrice(draft.purchasePrice) ?? null,
    min_level: minLevel(draft),
    default_location_id: draft.locationId || null,
    tracking: draft.tracking,
    tracks_best_before: draft.tracking !== "none" && draft.bestBefore,
  };
}

/** Only the fields that changed; null when nothing did or the draft is invalid. */
export function partUpdate(part: Part, draft: PartDraft): PartUpdate | null {
  if (draftProblems(draft).length > 0) return null;
  const update: PartUpdate = {};
  const description = draft.description.trim() || null;
  const unitPrice = parsePrice(draft.unitPrice) as string;
  const purchasePrice = parsePrice(draft.purchasePrice) ?? null;
  const level = minLevel(draft);

  if (draft.name.trim() !== part.name) update.name = draft.name.trim();
  if (description !== part.description) update.description = description;
  if (draft.unit.trim() !== part.unit) update.unit = draft.unit.trim();
  if (!draft.decimals !== part.whole_units) update.whole_units = !draft.decimals;
  if (Number(unitPrice) !== Number(part.unit_price)) update.unit_price = unitPrice;
  if (
    (purchasePrice === null) !== (part.purchase_price === null) ||
    (purchasePrice !== null && Number(purchasePrice) !== Number(part.purchase_price))
  ) {
    update.purchase_price = purchasePrice;
  }
  if (level !== part.min_level) update.min_level = level;
  if ((draft.locationId || null) !== part.default_location_id) {
    update.default_location_id = draft.locationId || null;
  }
  if ((part.tracking ?? "none") !== "none" && draft.bestBefore !== (part.tracks_best_before ?? false)) {
    update.tracks_best_before = draft.bestBefore;
  }

  return Object.keys(update).length > 0 ? update : null;
}
