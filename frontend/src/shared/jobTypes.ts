import type { DocumentLot, PartBalance, Tracking } from "./types";

// Mirrors the job flow in backend/app/workshop/schemas.py. Decimals arrive
// as strings in JSON.

export type WorkOrderStatus = "open" | "in_progress" | "paused" | "completed" | "invoiced";
export type Priority = "low" | "normal" | "high" | "urgent";
// Travel time in hours, call-outs, mileage in kilometres.
export type ChargeKind = "travel_time" | "callout" | "mileage";
export type PhotoKind = "damage" | "nameplate" | "finished" | "other";

export type Job = {
  id: string;
  order_number: string;
  description: string | null;
  status: WorkOrderStatus;
  created_at: string;
  machine_id: string | null;
  assigned_to: string | null;
  work_text: string | null;
  priority: Priority;
  // "2026-12-07", the day the job is planned for.
  planned_date: string | null;
  // The customer's "Er referens": a name, requisition or PO number.
  customer_reference?: string | null;
  // The start of the running work session, and the seconds of the
  // finished ones.
  timer_started_at: string | null;
  worked_seconds: number;
  billed_hours: string | null;
  // The office's hourly rate for this order; null for the customer's or
  // the company's.
  hourly_rate: string | null;
  completed_at: string | null;
  completed_by: string | null;
  invoiced_at: string | null;
  invoiced_by: string | null;
  // When and by whom the work text was written.
  work_text_edited_at?: string | null;
  work_text_edited_by?: string | null;
};

export type Customer = {
  id: string;
  name: string;
  // The customer's number in Pyramid; how imports and exports find it.
  customer_number: string | null;
  phone: string | null;
  address: string | null;
  email: string | null;
  org_number: string | null;
  // The customer's own hourly rate; null for the company's.
  hourly_rate: string | null;
  parts_discount_percent: string;
  terms: string | null;
  archived_at: string | null;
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
  created_at: string;
};

export type JobLine = {
  part_id: string;
  article_number: string;
  name: string;
  location: string | null;
  unit: string;
  quantity: number;
  // The price billed: the office's price on the order, else list_price.
  unit_price: string;
  list_price?: string;
  price_adjusted?: boolean;
  // Before the customer's discount on parts.
  amount: string;
  // Batches and serial numbers on the order, net of returns.
  lots?: DocumentLot[];
};

export type WorkSession = {
  id: string;
  // Both null for the time worked before sessions were recorded.
  user_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  // Up to now for the running session.
  seconds: number;
};

export type JobCharge = {
  id: string;
  kind: ChargeKind;
  quantity: string;
  note: string | null;
  user_id: string;
  created_at: string;
  // Null when no price is set for the kind.
  unit_price: string | null;
  // The office set this row's price.
  price_adjusted?: boolean;
  amount: string | null;
};

export type JobPhoto = {
  id: string;
  work_order_id: string;
  machine_id: string | null;
  kind: PhotoKind;
  caption: string | null;
  width: number;
  height: number;
  user_id: string;
  created_at: string;
};

export type MachineHistoryEntry = {
  work_order_id: string;
  order_number: string;
  status: WorkOrderStatus;
  completed_at: string | null;
  completed_by: string | null;
  text: string | null;
  // Parts fitted, net of returns.
  parts: { part_id: string; article_number: string; name: string; unit: string; quantity: number }[];
  photos: JobPhoto[];
};

// A work text that lost to a concurrent one; the later text wins and this
// one is kept (backend WorkOrderTextVersionDB).
export type TextVersion = {
  id: string;
  text: string;
  reason: "replaced" | "older_edit";
  written_by: string | null;
  written_at: string | null;
  saved_at: string;
};

export type JobDetail = {
  work_order: Job;
  customer: Customer | null;
  machine: Machine | null;
  machine_history: MachineHistoryEntry[];
  lines: JobLine[];
  sessions: WorkSession[];
  charges: JobCharge[];
  photos: JobPhoto[];
  text_versions: TextVersion[];
  hourly_rate: string;
  hours: string;
  labor_amount: string;
  parts_amount: string;
  // Travel, call-outs and mileage with a price.
  charges_amount: string;
  // Rows without a price, left out of the total.
  unpriced_charges: number;
  // Excluding VAT; basis has the VAT.
  total_amount: string;
  basis: InvoiceBasis;
  // What the basis says besides its rows: who, when, which order.
  invoice_facts?: InvoiceFacts;
};

export type InvoiceFacts = {
  customer_number: string | null;
  customer_reference?: string | null;
  // What the customer ordered.
  order_text: string | null;
  // The first and last day work was done ("2026-12-14").
  work_from: string | null;
  work_to: string | null;
  technicians: string[];
  machine_number: string | null;
  registration_number: string | null;
};

export type InvoiceLineKind = "labor" | ChargeKind | "part";

export type InvoiceBasisLine = {
  kind: InvoiceLineKind;
  // The part or the travel row the line comes from.
  ref_id: string | null;
  article_number: string | null;
  description: string;
  quantity: number;
  unit: string;
  // Null for a travel row without a price.
  unit_price: string | null;
  discount_percent: string;
  amount: string | null;
  price_adjusted: boolean;
};

// Who and what a frozen basis was billed for, as it was then.
export type BilledTo = {
  customer_name: string | null;
  customer_org_number: string | null;
  customer_address: string | null;
  customer_email: string | null;
  customer_terms: string | null;
  machine: string | null;
  work_text: string | null;
};

// The invoice basis: frozen once invoiced, else as it stands with today's
// prices (backend/app/workshop/billing.py).
export type InvoiceBasis = {
  frozen: boolean;
  created_at: string | null;
  created_by: string | null;
  lines: InvoiceBasisLine[];
  // Frozen only.
  billed_to: BilledTo | null;
  hourly_rate: string;
  rate_source: "order" | "customer" | "company" | "frozen";
  parts_discount_percent: string;
  vat_percent: string;
  net_amount: string;
  vat_amount: string;
  total_amount: string;
  unpriced: number;
};

// The company's prices excluding VAT (GET /workshop/prices).
export type Prices = {
  hourly_rate: string;
  travel_rate: string | null;
  callout_fee: string | null;
  mileage_rate: string | null;
  vat_percent: string;
  configured: boolean;
  updated_at: string | null;
  updated_by: string | null;
};

// The part fields the job flow uses (GET /workshop/parts).
export type StockPart = {
  id: string;
  article_number: string;
  name: string;
  stock_quantity: number;
  unit: string;
  // false: litres, metres... taken with up to three decimals.
  whole_units: boolean;
  unit_price?: string;
  // Code of the part's location (its shelf).
  location?: string | null;
  default_location_id?: string | null;
  // Stock per location; the technician takes from their van.
  stock_balances?: PartBalance[];
  needs_count?: boolean;
  aliases?: string[];
  // A scan of a package barcode means `factor` units.
  barcodes?: { code: string; package: string | null; factor: number }[];
  tracking?: Tracking;
  tracks_best_before?: boolean;
};

export type Person = { id: string; email: string };
