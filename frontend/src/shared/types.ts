import type { UserRole } from "./roles";
import type { BarcodeSymbology } from "../warehouse/barcodes";

// Mirrors backend/app/workshop/schemas.py. UUIDs and datetimes arrive as
// strings in JSON; quantities as numbers (up to three decimals); money as
// decimal strings.

export type WorkOrder = {
  id: string;
  order_number: string;
  description: string | null;
  status: string;
  created_at: string;
  // The job flow (jobTypes.ts Job has them all). Optional so the
  // stock pages keep working with the fields they use.
  machine_id?: string | null;
  assigned_to?: string | null;
  billed_hours?: string | null;
};

export type WorkOrderCreate = {
  order_number: string;
  description?: string | null;
};

// A retired number in the part summary: one entry per normalized number,
// excluding numbers that are active on the part again (backend
// PartDB.retired_numbers). The full history comes from
// GET /workshop/parts/{id}/numbers.
export type RetiredPartNumber = {
  number: string;
  retired_at: string;
};

// A barcode on the part or on a package of it: one scan means `factor`
// units of the part.
export type PartBarcode = {
  id: string;
  part_id: string;
  code: string;
  symbology: BarcodeSymbology;
  package: string | null;
  factor: number;
  created_by: string | null;
  created_at: string;
};

export type PartBarcodeCreate = {
  code: string;
  symbology: BarcodeSymbology;
  package?: string | null;
  factor: number;
};

// Stock of a part at one location (only locations that hold stock or are
// flagged for a count).
export type PartBalance = {
  location_id: string;
  location_code: string;
  // Below zero when more was taken than the system knew of.
  quantity: number;
  needs_count: boolean;
};

// How a part's stock is traced: not at all, per batch (lot number), or per
// serial number (one unit each).
export type Tracking = "none" | "batch" | "serial";

// A batch or serial number in a request, and how much of it moves.
export type LotLine = {
  number: string;
  // Always 1 for a serial number.
  quantity: number;
  // ISO date as printed on the goods; needed for a new lot of a part
  // that tracks best-before dates, when it is received or counted.
  best_before?: string | null;
};

// A lot moved by a document, and how much of it (positive).
export type DocumentLot = {
  lot_id: string;
  number: string;
  best_before: string | null;
  quantity: number;
};

export type LotLocationBalance = {
  location_id: string;
  location_code: string;
  quantity: number;
};

// GET /workshop/parts/{id}/lots and /workshop/stock-lots.
export type StockLot = {
  id: string;
  part_id: string;
  article_number: string;
  part_name: string;
  number: string;
  best_before: string | null;
  created_at: string;
  // Over all locations.
  quantity: number;
  // Locations where the lot's stock is not zero.
  balances: LotLocationBalance[];
};

// GET /workshop/stock-lots/{id}/trace: one movement of a lot, with the job,
// customer and machine it went to.
export type LotTraceEvent = {
  id: string;
  created_at: string;
  kind: string;
  quantity: number;
  location_id: string;
  location_code: string;
  location_name: string;
  user_id: string | null;
  reference: string | null;
  work_order_id: string | null;
  order_number: string | null;
  order_status: string | null;
  customer_name: string | null;
  machine_number: string | null;
  machine_model: string | null;
};

export type LotTrace = { lot: StockLot; events: LotTraceEvent[] };

export type Part = {
  id: string;
  // The active primary number.
  article_number: string;
  name: string;
  description: string | null;
  // Total over all locations; may be below zero.
  stock_quantity: number;
  created_at: string;
  // "st", "l", "m", ...; whole_units false allows three decimals.
  unit: string;
  whole_units: boolean;
  unit_price: string;
  purchase_price: string | null;
  min_level: number | null;
  // Purchasing (optional: older backends do not send them).
  max_level?: number | null;
  supplier_id?: string | null;
  supplier_article_number?: string | null;
  lead_time_days?: number | null;
  below_minimum: boolean;
  // Where the part is kept: receipts and counts go there by default.
  default_location_id: string | null;
  // Code of the default location (read only).
  location: string | null;
  // Some location of the part is flagged for a count.
  needs_count: boolean;
  stock_balances: PartBalance[];
  has_image: boolean;
  // Changes with every new image (use it to refetch).
  image_file: string | null;
  barcodes: PartBarcode[];
  // Active aliases: searchable and selectable like the primary number.
  // Optional: older backends do not send it; read it with `?? []`.
  aliases?: string[];
  // Historical only: shown as such, never selectable for a withdrawal.
  // Optional for the same reason as aliases.
  retired_numbers?: RetiredPartNumber[];
  // Optional: older backends do not send them; read with `?? "none"`.
  tracking?: Tracking;
  tracks_best_before?: boolean;
  // The first best-before date among the part's lots in stock.
  earliest_best_before?: string | null;
};

export type PartNumberKind = "primary" | "alias";

// One row of GET /workshop/parts/{id}/numbers, in history order.
export type PartNumber = {
  id: string;
  part_id: string;
  number: string;
  normalized_number: string;
  kind: PartNumberKind;
  note: string | null;
  created_by: string | null;
  created_at: string;
  retired_at: string | null;
  retired_by: string | null;
};

export type PartAliasCreate = {
  number: string;
  note?: string | null;
};

export type PrimaryNumberChange = {
  number: string;
  keep_old_as_alias: boolean;
  note?: string | null;
};

export type PartCreate = {
  article_number: string;
  name: string;
  description?: string | null;
  initial_stock: number;
  unit: string;
  whole_units: boolean;
  unit_price: string;
  purchase_price: string | null;
  min_level: number | null;
  max_level?: number | null;
  supplier_id?: string | null;
  supplier_article_number?: string | null;
  lead_time_days?: number | null;
  // Where the initial stock goes; the company's default when left out.
  default_location_id?: string | null;
  // A tracked part starts without stock: it comes in with receipts.
  tracking: Tracking;
  tracks_best_before: boolean;
};

// POST /workshop/parts/{id}/tracking. From no tracking, `lots` names the
// lots of the stock at every location that holds some.
export type PartTrackingChange = {
  tracking: Tracking;
  tracks_best_before: boolean;
  lots: (LotLine & { location_id: string })[];
};

// PATCH /workshop/parts/{id}: only the fields sent change.
export type PartUpdate = Partial<{
  name: string;
  description: string | null;
  unit: string;
  whole_units: boolean;
  unit_price: string;
  purchase_price: string | null;
  min_level: number | null;
  max_level: number | null;
  supplier_id: string | null;
  supplier_article_number: string | null;
  lead_time_days: number | null;
  default_location_id: string | null;
  tracks_best_before: boolean;
}>;

export type PartWithdrawal = {
  id: string;
  part_id: string;
  work_order_id: string;
  user_id: string;
  quantity: number;
  location_id: string;
  // Part of the quantity the location's recorded stock did not cover.
  shortfall?: number;
  lots?: DocumentLot[];
  created_at: string;
};

export type WithdrawalPurpose = "work_order" | "warranty" | "internal";

export type PartWithdrawalCreate = {
  part_id: string;
  // work_order: onto work_order_id; warranty/internal: the company's
  // standing GARANTI/INTERN order (never invoiced).
  purpose?: WithdrawalPurpose;
  work_order_id?: string | null;
  quantity: number;
  // Default: the user's van, else the part's location, else the company's.
  location_id?: string | null;
  // Serial numbers must be given; batches left out are taken first
  // expired first (FEFO).
  lots?: LotLine[] | null;
};

export type PartReturnCreate = {
  part_id: string;
  work_order_id: string;
  quantity: number;
  location_id?: string | null;
  // Of the lots on the order; may be left out when it holds only one.
  lots?: LotLine[] | null;
};

// Goods receipt (GET/POST /workshop/receipts). Increases stock.
export type StockReceipt = {
  id: string;
  part_id: string;
  user_id: string;
  quantity: number;
  reference: string | null;
  location_id: string;
  work_order_id?: string | null;
  lots?: DocumentLot[];
  created_at: string;
};

export type StockReceiptCreate = {
  part_id: string;
  quantity: number;
  reference?: string | null;
  // Default: the part's location, else the company's.
  location_id?: string | null;
  // Goods ordered for a repair: received and taken onto this work order.
  work_order_id?: string | null;
  // Required for a part with batch or serial numbers.
  lots?: LotLine[] | null;
  // The purchase order line the delivery is for (a sent order).
  purchase_order_line_id?: string | null;
};

export type ReconciliationStatus = "pending" | "approved" | "rejected";

export type Reconciliation = {
  id: string;
  part_id: string;
  // The counted location.
  location_id: string;
  // The counted lot, for a part with batch or serial numbers.
  lot_id?: string | null;
  lot_number?: string | null;
  lot_best_before?: string | null;
  // The location's (or lot's) balance when counted; may be below zero.
  expected_quantity: number;
  actual_quantity: number;
  status: ReconciliationStatus;
  notes: string | null;
  // null for reconciliations registered before this was recorded.
  created_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
};

export type ReconciliationCreate = {
  part_id: string;
  actual_quantity: number;
  notes?: string | null;
  // Default: the part's location, else the company's.
  location_id?: string | null;
  // Required for a part with batch or serial numbers.
  lot_number?: string | null;
  best_before?: string | null;
};

// Stock locations (GET /workshop/locations): the warehouse tree
// (warehouse > zone > shelf > bin) and the technicians' vans.
export type LocationKind = "warehouse" | "zone" | "shelf" | "bin" | "vehicle";

export type StockLocation = {
  id: string;
  kind: LocationKind;
  code: string;
  name: string;
  // "Huvudlager › Zon A › Hylla 14B"
  path: string;
  parent_id: string | null;
  // The van's technician; null for every other kind.
  technician_id: string | null;
  is_default: boolean;
  created_at: string;
  archived_at: string | null;
};

export type StockLocationCreate = {
  kind: LocationKind;
  code: string;
  name: string;
  parent_id?: string | null;
  technician_id?: string | null;
};

// Only the fields sent change; the kind never does.
export type StockLocationUpdate = Partial<{
  code: string;
  name: string;
  parent_id: string | null;
  technician_id: string;
}>;

// GET /workshop/stock-balances.
export type StockBalance = {
  part_id: string;
  location_id: string;
  quantity: number;
  needs_count: boolean;
  updated_at: string;
};

export type StockTransfer = {
  id: string;
  part_id: string;
  from_location_id: string;
  to_location_id: string;
  quantity: number;
  user_id: string;
  lots?: DocumentLot[];
  created_at: string;
};

export type StockTransferCreate = {
  part_id: string;
  from_location_id: string;
  to_location_id: string;
  quantity: number;
  lots?: LotLine[] | null;
};

export type MovementKind =
  | "opening_balance"
  | "receipt"
  | "withdrawal"
  | "return"
  | "transfer_in"
  | "transfer_out"
  | "count_adjustment"
  | "tracking_change"
  | "stock_count";

// One row of the stock ledger (GET /workshop/stock-movements), newest first.
export type StockMovement = {
  id: string;
  // Ledger order; the last row's sequence fetches the next page.
  sequence: number;
  part_id: string;
  location_id: string;
  kind: MovementKind;
  // Signed: positive in, negative out.
  quantity: number;
  balance_after: number;
  // null for opening balances from the move to locations.
  user_id: string | null;
  receipt_id: string | null;
  withdrawal_id: string | null;
  return_id: string | null;
  transfer_id: string | null;
  reconciliation_id: string | null;
  tracking_change_id?: string | null;
  stock_count_id?: string | null;
  lot_id?: string | null;
  lot_number?: string | null;
  // The work order of a withdrawal or a return.
  work_order_id?: string | null;
  created_at: string;
};

export type ReviewDecision = "approved" | "rejected";

// Stock counts (inventeringar): many balances counted by many people,
// reviewed and approved as a whole (backend stock_count_service.py).

// full: everything in stock (or flagged) under the location; rolling: the
// parts counted longest ago; flagged: the balances flagged for a count.
export type StockCountKind = "full" | "rolling" | "flagged";

// counting -> review -> approved; a recount sends it back to counting;
// cancelled from counting or review.
export type StockCountStatus = "counting" | "review" | "approved" | "cancelled";

export type CountReason =
  | "damaged"
  | "expired"
  | "shrinkage"
  | "misplaced"
  | "registration_error"
  | "found"
  | "other";

export type StockCountCreate = {
  name: string;
  kind: StockCountKind;
  blind: boolean;
  // The location with every location in it; null for all.
  location_id: string | null;
  // Rolling counts only: how many parts.
  parts?: number | null;
  notes?: string | null;
};

// What was counted: of a line, or of a part found where the count did not
// expect it (part and location, and the lot of a tracked part). Added to
// the line; negative corrects an earlier entry, 0 records "none there".
export type StockCountEntryCreate =
  | { line_id: string; quantity: number; comment?: string | null }
  | {
      part_id: string;
      location_id: string;
      lot_number?: string | null;
      best_before?: string | null;
      quantity: number;
      comment?: string | null;
    };

export type StockCountEntry = {
  id: string;
  round: number;
  quantity: number;
  comment: string | null;
  user_id: string;
  user_email: string;
  created_at: string;
};

export type StockCountLine = {
  id: string;
  part_id: string;
  article_number: string;
  part_name: string;
  unit: string;
  whole_units: boolean;
  tracking: Tracking;
  location_id: string;
  location_code: string;
  lot_id: string | null;
  lot_number: string | null;
  lot_best_before: string | null;
  round: number;
  // Added while counting: not expected there.
  found: boolean;
  // Sent back for a recount and not counted again yet.
  recount: boolean;
  reason: CountReason | null;
  note: string | null;
  // The sum of this round's entries; null until counted.
  counted: number | null;
  // null while hidden (a blind count being counted) or not read yet.
  expected: number | null;
  difference: number | null;
  purchase_price: string | null;
  difference_value: string | null;
  // Stock moved in or out since the line was first counted this round.
  moved_since: number | null;
  // Every entry, earlier rounds included.
  entries: StockCountEntry[];
};

export type StockCountUnknown = {
  id: string;
  location_id: string;
  location_code: string;
  description: string;
  code: string | null;
  quantity: number;
  user_id: string;
  user_email: string;
  created_at: string;
  resolution: "linked" | "dismissed" | null;
  line_id: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_comment: string | null;
};

export type StockCountUnknownCreate = {
  location_id: string;
  description: string;
  code?: string | null;
  quantity: number;
};

export type StockCountUnknownResolve = {
  resolution: "linked" | "dismissed";
  part_id?: string | null;
  lot_number?: string | null;
  best_before?: string | null;
  comment?: string | null;
};

export type StockCountSummary = {
  id: string;
  name: string;
  kind: StockCountKind;
  blind: boolean;
  location_id: string | null;
  status: StockCountStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  line_count: number;
  counted_count: number;
  open_unknown_count: number;
};

export type StockCountDetail = StockCountSummary & {
  // Whether expected quantities and differences are shown to the caller.
  shows_expected: boolean;
  // The caller counted in it, so cannot approve it.
  counted_by_you: boolean;
  difference_value: string | null;
  lines: StockCountLine[];
  unknowns: StockCountUnknown[];
};

export type { ApiRequest } from "../api/client";

// GET /workshop/users: users referenced in the tenant's workshop records.
export type WorkshopUserIdentity = {
  id: string;
  email: string;
};

// GET /auth/me and /users: a signed-in or listed user.
export type AppUser = {
  id: string;
  email: string;
  role: UserRole;
  tenant_id: string | null;
  is_active: boolean;
};

export type WorkshopUser = {
  id: string;
  role: UserRole;
  // The signed-in user's address (from /auth/me), for "Mig själv" in
  // "Skicka med e-post".
  email?: string;
};

// Purchasing (/workshop/suppliers, /purchase-suggestions, /purchase-orders).
export type Supplier = {
  id: string;
  name: string;
  // Our customer number at the supplier.
  customer_number: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
};

export type SupplierInput = {
  name?: string;
  customer_number?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
  archived?: boolean;
};

export type PurchaseSuggestion = {
  part_id: string;
  article_number: string;
  name: string;
  unit: string;
  stock: number;
  // On sent orders, not yet received.
  on_order: number;
  min_level: number;
  max_level: number | null;
  suggested_quantity: number;
  supplier_id: string | null;
  supplier_name: string | null;
  supplier_article_number: string | null;
  purchase_price: string | null;
  lead_time_days: number | null;
};

export type PurchaseOrderStatus = "draft" | "ordered" | "received" | "cancelled";

export type PurchaseOrderLine = {
  id: string;
  part_id: string;
  quantity: number;
  received_quantity: number;
  unit_price: string | null;
};

export type PurchaseOrder = {
  id: string;
  number: number;
  supplier_id: string;
  status: PurchaseOrderStatus;
  note: string | null;
  expected_date: string | null;
  created_by: string;
  created_at: string;
  ordered_at: string | null;
  ordered_by: string | null;
  closed_at: string | null;
  closed_by: string | null;
  lines: PurchaseOrderLine[];
};

export type PurchaseOrderCreate = {
  supplier_id: string;
  lines: { part_id: string; quantity: number; unit_price?: string | null }[];
  note?: string | null;
  expected_date?: string | null;
};

// Van levels (GET/PUT /workshop/locations/{id}/levels).
export type LocationLevel = {
  part_id: string;
  article_number: string;
  name: string;
  unit: string;
  min_level: number;
  max_level: number;
  stock: number;
  // Up to the maximum when below the minimum, else 0.
  refill: number;
  // Null: the van is the part's own location.
  source_location_id: string | null;
  source_stock: number;
};

// Planned parts of a job (GET/PUT /workshop/work-orders/{id}/planned-parts).
export type PlannedPart = {
  part_id: string;
  article_number: string;
  name: string;
  unit: string;
  quantity: number;
  on_job: number;
};

// GET /workshop/pick-list?date=YYYY-MM-DD
export type PickLine = {
  part_id: string;
  article_number: string;
  name: string;
  unit: string;
  planned: number;
  on_job: number;
  to_pick: number;
  van_stock: number | null;
  source_location_id: string;
  source_stock: number;
};

export type PickListJob = {
  work_order_id: string;
  order_number: string;
  description: string | null;
  customer_name: string | null;
  assigned_to: string | null;
  van_location_id: string | null;
  lines: PickLine[];
};
