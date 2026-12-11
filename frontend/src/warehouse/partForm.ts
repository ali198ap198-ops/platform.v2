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
  // Purchasing: order up to this level ("" for twice the minimum), the
  // usual supplier, its number for the part and its delivery time.
  maxLevel: string;
  supplierId: string;
  supplierArticleNumber: string;
  leadTimeDays: string;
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
  maxLevel: "",
  supplierId: "",
  supplierArticleNumber: "",
  leadTimeDays: "",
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
    maxLevel: part.max_level == null ? "" : String(part.max_level).replace(".", ","),
    supplierId: part.supplier_id ?? "",
    supplierArticleNumber: part.supplier_article_number ?? "",
    leadTimeDays: part.lead_time_days == null ? "" : String(part.lead_time_days),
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
  const max = draft.maxLevel.trim() ? parseQuantity(draft.maxLevel, unitInfo(draft), true) : null;
  if (draft.maxLevel.trim() && max === null) {
    problems.push("Maxnivån ska vara ett tal, eller tom.");
  } else if (max !== null) {
    const min = minLevel(draft);
    if (!draft.minLevel.trim()) problems.push("Ange en miniminivå för att använda maxnivå.");
    else if (min !== null && max < min) problems.push("Maxnivån kan inte vara lägre än miniminivån.");
  }
  const days = draft.leadTimeDays.trim();
  if (days && (!/^\d{1,3}$/.test(days) || Number(days) > 365)) {
    problems.push("Leveranstiden ska vara ett antal dagar (0–365), eller tom.");
  }
  if (draft.supplierArticleNumber.trim().length > 100) problems.push("Leverantörens artikelnummer får vara högst 100 tecken.");
  if (draft.tracking === "serial" && draft.decimals) {
    problems.push("En artikel med serienummer räknas i hela enheter.");
  }
  return problems;
}

function minLevel(draft: PartDraft): number | null {
  return draft.minLevel.trim() ? parseQuantity(draft.minLevel, unitInfo(draft), true) : null;
}

function maxLevel(draft: PartDraft): number | null {
  return draft.maxLevel.trim() ? parseQuantity(draft.maxLevel, unitInfo(draft), true) : null;
}

function leadTime(draft: PartDraft): number | null {
  return draft.leadTimeDays.trim() ? Number(draft.leadTimeDays.trim()) : null;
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
    max_level: maxLevel(draft),
    supplier_id: draft.supplierId || null,
    supplier_article_number: draft.supplierArticleNumber.trim() || null,
    lead_time_days: leadTime(draft),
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
  const max = maxLevel(draft);
  if (max !== (part.max_level ?? null)) update.max_level = max;
  if ((draft.supplierId || null) !== (part.supplier_id ?? null)) update.supplier_id = draft.supplierId || null;
  const supplierNumber = draft.supplierArticleNumber.trim() || null;
  if (supplierNumber !== (part.supplier_article_number ?? null)) update.supplier_article_number = supplierNumber;
  const days = leadTime(draft);
  if (days !== (part.lead_time_days ?? null)) update.lead_time_days = days;
  if ((draft.locationId || null) !== part.default_location_id) {
    update.default_location_id = draft.locationId || null;
  }
  if ((part.tracking ?? "none") !== "none" && draft.bestBefore !== (part.tracks_best_before ?? false)) {
    update.tracks_best_before = draft.bestBefore;
  }

  return Object.keys(update).length > 0 ? update : null;
}
