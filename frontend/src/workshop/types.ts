import type { UserRole } from "../roles";
import type { BarcodeSymbology } from "./barcodes";

// Mirrors backend/app/workshop/schemas.py. UUIDs and datetimes arrive as
// strings in JSON; quantities as numbers (up to three decimals); money as
// decimal strings.

export type WorkOrder = {
  id: string;
  order_number: string;
  description: string | null;
  status: string;
  created_at: string;
  // The job flow (src/jobs/types.ts Job has them all). Optional so the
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

export type Part = {
  id: string;
  // The active primary number.
  article_number: string;
  name: string;
  description: string | null;
  stock_quantity: number;
  created_at: string;
  // "st", "l", "m", ...; whole_units false allows three decimals.
  unit: string;
  whole_units: boolean;
  unit_price: string;
  purchase_price: string | null;
  min_level: number | null;
  below_minimum: boolean;
  location: string | null;
  needs_count: boolean;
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
  location: string | null;
}>;

export type PartWithdrawal = {
  id: string;
  part_id: string;
  work_order_id: string;
  user_id: string;
  quantity: number;
  // Part of the quantity the recorded stock did not cover.
  shortfall?: number;
  created_at: string;
};

export type PartWithdrawalCreate = {
  part_id: string;
  work_order_id: string;
  quantity: number;
};

// Goods receipt (GET/POST /workshop/receipts). Increases stock.
export type StockReceipt = {
  id: string;
  part_id: string;
  user_id: string;
  quantity: number;
  reference: string | null;
  created_at: string;
};

export type StockReceiptCreate = {
  part_id: string;
  quantity: number;
  reference?: string | null;
};

export type ReconciliationStatus = "pending" | "approved" | "rejected";

export type Reconciliation = {
  id: string;
  part_id: string;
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
};

export type ReviewDecision = "approved" | "rejected";

export type ApiRequest = (
  path: string,
  options?: RequestInit
) => Promise<unknown>;

// GET /workshop/users: users referenced in the tenant's workshop records.
export type WorkshopUserIdentity = {
  id: string;
  email: string;
};

export type WorkshopUser = {
  id: string;
  role: UserRole;
};
