// The demo's data and the helpers every part of the in-browser API uses.
//
// The demo build (VITE_DEMO=1) answers the app's API calls in the browser
// (see install.ts), so the app can be tried from a link without a server.
// The data mirrors the backend's tables closely enough for the same rules
// to apply: the stock ledger with balances per location and lot, work
// sessions, the frozen invoice basis, stock counts and the audit log. The
// real backend (backend/app) stays the authority; this is a copy of its
// behaviour for trying the app. All data is made up.

import type { UserRole } from "../shared/roles.ts";

export const STATE_VERSION = 3;
export const TENANT_ID = "6f1c2a9e-0d1b-4c55-9a51-3d2f6c0e8b10";
export const TENANT_NAME = "Demoverkstad";
export const DEMO_PASSWORD = "Demo1234!";
export const TIME_ZONE = "Europe/Stockholm";

export type User = {
  id: string;
  email: string;
  role: UserRole;
  is_active: boolean;
  password: string;
};

export type Customer = {
  id: string;
  name: string;
  customer_number: string | null;
  phone: string | null;
  address: string | null;
  email: string | null;
  org_number: string | null;
  hourly_rate: number | null;
  parts_discount_percent: number;
  terms: string | null;
  archived_at: string | null;
  archived_by: string | null;
  created_at: string;
};

export type Machine = {
  id: string;
  machine_number: string;
  model: string;
  registration_number: string | null;
  year: number | null;
  customer_id: string;
  notes: string | null;
  archived_at: string | null;
  archived_by: string | null;
  created_at: string;
};

export type Prices = {
  hourly_rate: number;
  travel_rate: number | null;
  callout_fee: number | null;
  mileage_rate: number | null;
  vat_percent: number;
  updated_at: string;
  updated_by: string;
};

export type LocationKind = "warehouse" | "zone" | "shelf" | "bin" | "vehicle";

export type Location = {
  id: string;
  kind: LocationKind;
  code: string;
  name: string;
  parent_id: string | null;
  technician_id: string | null;
  is_default: boolean;
  created_by: string | null;
  created_at: string;
  archived_at: string | null;
  archived_by: string | null;
};

export type Tracking = "none" | "batch" | "serial";

export type Part = {
  id: string;
  article_number: string;
  name: string;
  description: string | null;
  unit: string;
  whole_units: boolean;
  unit_price: number;
  purchase_price: number | null;
  min_level: number | null;
  max_level: number | null;
  supplier_id: string | null;
  supplier_article_number: string | null;
  lead_time_days: number | null;
  default_location_id: string | null;
  tracking: Tracking;
  tracks_best_before: boolean;
  image: string | null;
  image_file: string | null;
  created_at: string;
};

export type PartNumber = {
  id: string;
  sequence: number;
  part_id: string;
  number: string;
  kind: "primary" | "alias";
  note: string | null;
  created_by: string | null;
  created_at: string;
  retired_at: string | null;
  retired_by: string | null;
};

export type Barcode = {
  id: string;
  part_id: string;
  code: string;
  symbology: string;
  package: string | null;
  factor: number;
  created_by: string | null;
  created_at: string;
};

export type Lot = {
  id: string;
  part_id: string;
  number: string;
  best_before: string | null;
  created_by: string | null;
  created_at: string;
};

export type Balance = {
  part_id: string;
  location_id: string;
  quantity: number;
  needs_count: boolean;
  updated_at: string;
};

export type LotBalance = {
  part_id: string;
  location_id: string;
  lot_id: string;
  quantity: number;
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

export type Movement = {
  id: string;
  sequence: number;
  part_id: string;
  location_id: string;
  kind: MovementKind;
  quantity: number;
  balance_after: number;
  user_id: string | null;
  receipt_id: string | null;
  withdrawal_id: string | null;
  return_id: string | null;
  transfer_id: string | null;
  reconciliation_id: string | null;
  tracking_change_id: string | null;
  stock_count_id: string | null;
  lot_id: string | null;
  created_at: string;
};

export type Withdrawal = {
  id: string;
  part_id: string;
  work_order_id: string;
  user_id: string;
  quantity: number;
  location_id: string;
  shortfall: number;
  created_at: string;
};

export type PartReturn = Omit<Withdrawal, "shortfall">;

export type Receipt = {
  id: string;
  part_id: string;
  user_id: string;
  quantity: number;
  reference: string | null;
  location_id: string;
  work_order_id: string | null;
  purchase_order_line_id: string | null;
  idempotency_key: string;
  created_at: string;
};

export type Supplier = {
  id: string;
  name: string;
  customer_number: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
};

export type PurchaseOrderLine = {
  id: string;
  part_id: string;
  quantity: number;
  received_quantity: number;
  unit_price: number | null;
};

export type PurchaseOrder = {
  id: string;
  number: number;
  supplier_id: string;
  status: "draft" | "ordered" | "received" | "cancelled";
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

export type LocationLevel = { location_id: string; part_id: string; min_level: number; max_level: number };

export type PlannedPart = { work_order_id: string; part_id: string; quantity: number; created_at: string };

export type Transfer = {
  id: string;
  part_id: string;
  from_location_id: string;
  to_location_id: string;
  quantity: number;
  user_id: string;
  idempotency_key: string;
  created_at: string;
};

export type Reconciliation = {
  id: string;
  part_id: string;
  location_id: string;
  lot_id: string | null;
  expected_quantity: number;
  actual_quantity: number;
  status: "pending" | "approved" | "rejected";
  notes: string | null;
  created_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
};

export type WorkOrderStatus = "open" | "in_progress" | "paused" | "completed" | "invoiced";
export type Priority = "low" | "normal" | "high" | "urgent";

export type WorkOrder = {
  id: string;
  order_number: string;
  description: string | null;
  status: WorkOrderStatus;
  created_at: string;
  machine_id: string | null;
  assigned_to: string | null;
  work_text: string | null;
  work_text_edited_at: string | null;
  work_text_edited_by: string | null;
  priority: Priority;
  planned_date: string | null;
  // The customer's "Er referens" (optional: older saved demo data has none).
  customer_reference?: string | null;
  billed_hours: number | null;
  hourly_rate: number | null;
  completed_at: string | null;
  completed_by: string | null;
  invoiced_at: string | null;
  invoiced_by: string | null;
};

export type WorkSession = {
  id: string;
  work_order_id: string;
  user_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  seconds: number;
};

export type ChargeKind = "travel_time" | "callout" | "mileage";

export type Charge = {
  id: string;
  work_order_id: string;
  kind: ChargeKind;
  quantity: number;
  note: string | null;
  unit_price: number | null;
  user_id: string;
  created_at: string;
};

export type PartPrice = { work_order_id: string; part_id: string; unit_price: number; set_by: string };

export type Photo = {
  id: string;
  work_order_id: string;
  machine_id: string | null;
  kind: "damage" | "nameplate" | "finished" | "other";
  caption: string | null;
  width: number;
  height: number;
  user_id: string;
  created_at: string;
};

export type TextVersion = {
  id: string;
  work_order_id: string;
  text: string;
  reason: "replaced" | "older_edit";
  written_by: string | null;
  written_at: string | null;
  saved_at: string;
};

export type BasisLine = {
  kind: "labor" | ChargeKind | "part";
  ref_id: string | null;
  article_number: string | null;
  description: string;
  quantity: number;
  unit: string;
  unit_price: number | null;
  discount_percent: number;
  amount: number | null;
  price_adjusted: boolean;
};

export type InvoiceBasis = {
  id: string;
  work_order_id: string;
  order_number: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_org_number: string | null;
  customer_address: string | null;
  customer_email: string | null;
  customer_terms: string | null;
  machine: string | null;
  work_text: string | null;
  vat_percent: number;
  net_amount: number;
  vat_amount: number;
  total_amount: number;
  lines: BasisLine[];
  created_by: string;
  created_at: string;
};

export type CountStatus = "counting" | "review" | "approved" | "cancelled";

export type StockCount = {
  id: string;
  name: string;
  kind: "full" | "rolling" | "flagged";
  blind: boolean;
  location_id: string | null;
  status: CountStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
};

export type CountLine = {
  id: string;
  count_id: string;
  part_id: string;
  location_id: string;
  lot_id: string | null;
  round: number;
  found: boolean;
  recount: boolean;
  reason: string | null;
  note: string | null;
  expected_quantity: number | null;
  expected_sequence: number | null;
};

export type CountEntry = {
  id: string;
  count_id: string;
  line_id: string;
  round: number;
  quantity: number;
  comment: string | null;
  user_id: string;
  created_at: string;
};

export type CountUnknown = {
  id: string;
  count_id: string;
  location_id: string;
  description: string;
  code: string | null;
  quantity: number;
  user_id: string;
  created_at: string;
  resolution: "linked" | "dismissed" | null;
  line_id: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_comment: string | null;
};

export type IntegrationRun = {
  id: string;
  system: string;
  direction: "import" | "export";
  entity: string;
  file_format: string;
  dry_run: boolean;
  status: "succeeded" | "failed";
  file_name: string;
  file_size: number;
  file_sha256: string;
  summary: Record<string, unknown>;
  errors: Record<string, unknown>[];
  changes: Record<string, unknown>[];
  // Base64 of an export's file.
  content: string | null;
  media_type: string | null;
  repeat_of: string | null;
  order_ids: string[];
  created_by: string;
  created_at: string;
};

export type AuditEntry = {
  id: string;
  created_at: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown>;
  request_id?: string | null;
};

// fingerprint: the method, path, query and JSON body, as the backend hashes them.
export type StoredAnswer = { fingerprint: string; status: number; body: unknown; saved_at: string };

export type CompanyLogo = { image: string; jpeg: string; width: number; height: number; updated_at: string };

export type State = {
  version: number;
  sequence: number;
  users: User[];
  customers: Customer[];
  machines: Machine[];
  prices: Prices | null;
  locations: Location[];
  parts: Part[];
  partNumbers: PartNumber[];
  barcodes: Barcode[];
  lots: Lot[];
  balances: Balance[];
  lotBalances: LotBalance[];
  movements: Movement[];
  withdrawals: Withdrawal[];
  returns: PartReturn[];
  receipts: Receipt[];
  transfers: Transfer[];
  reconciliations: Reconciliation[];
  workOrders: WorkOrder[];
  sessions: WorkSession[];
  charges: Charge[];
  partPrices: PartPrice[];
  photos: Photo[];
  // Photo id -> data URL of the (downscaled) picture.
  photoData: Record<string, string>;
  textVersions: TextVersion[];
  bases: InvoiceBasis[];
  counts: StockCount[];
  countLines: CountLine[];
  countEntries: CountEntry[];
  countUnknowns: CountUnknown[];
  integration: {
    config: Record<string, unknown>;
    export_invoices_from: string | null;
    updated_at: string;
    updated_by: string;
  } | null;
  runs: IntegrationRun[];
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  locationLevels: LocationLevel[];
  plannedParts: PlannedPart[];
  // The seller's details on customer documents (optional: older saved
  // demo data has none).
  companyDetails?: Record<string, unknown> | null;
  // The company's logo on its documents and in the menu (optional, as
  // companyDetails). `jpeg` is printed on the PDFs; `image` is what the app
  // shows (a PNG keeps its transparency).
  companyLogo?: CompanyLogo | null;
  audit: AuditEntry[];
  // Idempotency-Key -> the answer given, so a change sent again is made once.
  answers: Record<string, StoredAnswer>;
};

export function emptyState(): State {
  return {
    version: STATE_VERSION,
    sequence: 0,
    users: [],
    customers: [],
    machines: [],
    prices: null,
    locations: [],
    parts: [],
    partNumbers: [],
    barcodes: [],
    lots: [],
    balances: [],
    lotBalances: [],
    movements: [],
    withdrawals: [],
    returns: [],
    receipts: [],
    transfers: [],
    reconciliations: [],
    workOrders: [],
    sessions: [],
    charges: [],
    partPrices: [],
    photos: [],
    photoData: {},
    textVersions: [],
    bases: [],
    counts: [],
    countLines: [],
    countEntries: [],
    countUnknowns: [],
    integration: null,
    runs: [],
    suppliers: [],
    purchaseOrders: [],
    locationLevels: [],
    plannedParts: [],
    audit: [],
    answers: {},
  };
}

// -------------------------
// Errors
// -------------------------

/** An answer other than 2xx, with the backend's message. */
export class Fail extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, detail: unknown) {
    super(typeof detail === "string" ? detail : "Request failed");
    this.status = status;
    this.detail = detail;
  }
}

export const notFound = (what: string) => new Fail(404, `${what} not found`);
export const conflict = (detail: string) => new Fail(409, detail);
export const unprocessable = (detail: string) => new Fail(422, detail);
export const forbidden = (detail: string) => new Fail(403, detail);

/** A request body that fails a check over several fields (a pydantic
 * model validator). */
export function invalidBody(message: string): Fail {
  return new Fail(422, [{ loc: ["body"], msg: `Value error, ${message}`, type: "value_error" }]);
}

/** A request body field that does not pass the backend's validation. */
export function invalid(field: string, message: string): Fail {
  return new Fail(422, [{ loc: ["body", ...field.split(".")], msg: message, type: "value_error" }]);
}

// -------------------------
// Ids, times and numbers
// -------------------------

let counter = 0;
export function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    counter += 1;
    const hex = (Date.now().toString(16) + counter.toString(16).padStart(6, "0") + Math.random().toString(16).slice(2))
      .padEnd(32, "0")
      .slice(0, 32);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }
}

// Every timestamp the demo writes comes from here, a millisecond apart at
// least, so "newest first" is never a tie.
let lastStamp = 0;
export function nowIso(): string {
  const stamp = Math.max(Date.now(), lastStamp + 1);
  lastStamp = stamp;
  return new Date(stamp).toISOString();
}

export function isoMinus(iso: string, ms: number): string {
  return new Date(Date.parse(iso) - ms).toISOString();
}

/** The workshop's date today ("2026-12-07"), or `days` from today. */
export function today(days = 0): string {
  const at = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(at);
}

/** The workshop's date of a moment. */
export function localDate(iso: string | null): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(iso));
}

/** A quantity: at most three decimals. */
export function qty(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Money rounded to the öre, halves away from zero as on an invoice. */
export function money(value: number): number {
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(value) * 100 + 1e-7)) / 100;
}

/** Money as the backend sends it: a decimal string with two decimals. */
export function moneyText(value: number): string;
export function moneyText(value: number | null): string | null;
export function moneyText(value: number | null): string | null {
  return value === null ? null : money(value).toFixed(2);
}

/** "2.5" for 2.500, "3" for 3.000: for messages and the audit log. */
export function quantityText(value: number): string {
  return String(qty(value));
}

export function isWhole(value: number | null): boolean {
  return value === null || Number.isInteger(qty(value));
}

/** Compared the way the database compares numbers and codes. */
export function normalized(text: string): string {
  return text.trim().toUpperCase();
}

// -------------------------
// Request values
// -------------------------

export type Body = Record<string, unknown>;

export function has(body: Body, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field);
}

export function text(body: Body, field: string, options: { required?: boolean; max?: number } = {}): string | null {
  const value = body[field];
  if (value === undefined || value === null) {
    if (options.required) throw invalid(field, "Field required");
    return null;
  }
  if (typeof value !== "string") throw invalid(field, "Input should be a valid string");
  if (options.max !== undefined && value.length > options.max) {
    throw invalid(field, `String should have at most ${options.max} characters`);
  }
  if (options.required && !value.trim()) throw invalid(field, "String should have at least 1 character");
  return value;
}

export function requiredText(body: Body, field: string, max?: number): string {
  return text(body, field, { required: true, max }) as string;
}

/** A trimmed text, or null when empty. */
export function clean(value: string | null | undefined): string | null {
  return (value ?? "").trim() || null;
}

export function number(body: Body, field: string, options: { required?: boolean; min?: number; max?: number; gt?: number; places?: number } = {}): number | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === "") {
    if (options.required) throw invalid(field, "Field required");
    return null;
  }
  const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(value)) throw invalid(field, "Input should be a valid decimal");
  if (options.gt !== undefined && !(value > options.gt)) throw invalid(field, `Input should be greater than ${options.gt}`);
  if (options.min !== undefined && value < options.min) {
    throw invalid(field, `Input should be greater than or equal to ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) throw invalid(field, `Input should be less than or equal to ${options.max}`);
  if (options.places !== undefined) {
    const scaled = value * 10 ** options.places;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      throw invalid(field, `Decimal input should have no more than ${options.places} decimal places`);
    }
  }
  return value;
}

/** A quantity in a request: more than zero, at most three decimals. */
export function quantity(body: Body, field: string): number {
  return number(body, field, { required: true, gt: 0, max: 999_999_999.999, places: 3 }) as number;
}

/** A price in kronor, to the öre. */
export function price(body: Body, field: string, required = false): number | null {
  return number(body, field, { required, min: 0, max: 99_999_999, places: 2 });
}

export function percent(body: Body, field: string, required = false): number | null {
  return number(body, field, { required, min: 0, max: 100, places: 2 });
}

export function bool(body: Body, field: string, fallback: boolean): boolean {
  const value = body[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw invalid(field, "Input should be a valid boolean");
  return value;
}

export function oneOf<T extends string>(body: Body, field: string, allowed: readonly T[], fallback?: T): T {
  const value = body[field];
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    throw invalid(field, "Field required");
  }
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    const quoted = allowed.map((item) => `'${item}'`);
    const listed = quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}` : (quoted[0] ?? "");
    throw invalid(field, `Input should be ${listed}`);
  }
  return value as T;
}

export function dateValue(body: Body, field: string): string | null {
  const value = body[field];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw invalid(field, "Input should be a valid date");
  }
  return value;
}

/** An aware datetime from a request, or null. */
export function moment(body: Body, field: string): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw invalid(field, "Input should be a valid datetime");
  }
  return new Date(value).toISOString();
}

// -------------------------
// The audit log
// -------------------------

// The id of the request being answered, written with its audit entries as
// the backend's request-id middleware does.
let requestId: string | null = null;
export function setRequestId(id: string | null): void {
  requestId = id;
}

export function record(
  state: State,
  action: string,
  actorId: string | null,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown>,
): void {
  state.audit.push({
    id: newId(),
    created_at: nowIso(),
    actor_id: actorId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    request_id: requestId,
  });
}

// -------------------------
// The caller
// -------------------------

export type Actor = { user: User; role: UserRole; id: string };

// -------------------------
// Characters an article, batch or serial number must not hold
// (backend/app/workshop/part_number_rules.py FORBIDDEN_RANGES)
// -------------------------

const FORBIDDEN_RANGES: [number, number][] = [
  [0x0000, 0x001f], [0x007f, 0x00a0], [0x00ad, 0x00ad], [0x0600, 0x0605], [0x061c, 0x061c], [0x06dd, 0x06dd],
  [0x070f, 0x070f], [0x0890, 0x0891], [0x08e2, 0x08e2], [0x1680, 0x1680], [0x180e, 0x180e], [0x2000, 0x200f],
  [0x2028, 0x202f], [0x205f, 0x2064], [0x2066, 0x206f], [0x3000, 0x3000], [0xfeff, 0xfeff], [0xfff9, 0xfffb],
  [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a],
  [0xe0001, 0xe0001], [0xe0020, 0xe007f],
];

/** The first forbidden character in `value`, as U+XXXX, or null. */
export function forbiddenCharacter(value: string): string | null {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (FORBIDDEN_RANGES.some(([first, last]) => code >= first && code <= last)) {
      return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
    }
  }
  return null;
}
