import type { DocumentLot, PartBalance, Tracking } from "../workshop/types";

// Mirrors the job flow in backend/app/workshop/schemas.py. Decimals arrive
// as strings in JSON.

export type WorkOrderStatus = "open" | "in_progress" | "paused" | "completed" | "invoiced";

export type Job = {
  id: string;
  order_number: string;
  description: string | null;
  status: WorkOrderStatus;
  created_at: string;
  machine_id: string | null;
  assigned_to: string | null;
  work_text: string | null;
  timer_started_at: string | null;
  worked_seconds: number;
  billed_hours: string | null;
  completed_at: string | null;
  completed_by: string | null;
  invoiced_at: string | null;
  invoiced_by: string | null;
};

export type Customer = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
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
  created_at: string;
};

export type JobLine = {
  part_id: string;
  article_number: string;
  name: string;
  location: string | null;
  unit: string;
  quantity: number;
  unit_price: string;
  amount: string;
  // Batches and serial numbers on the order, net of returns.
  lots?: DocumentLot[];
};

export type MachineHistoryEntry = {
  work_order_id: string;
  order_number: string;
  completed_at: string | null;
  text: string | null;
};

export type JobDetail = {
  work_order: Job;
  customer: Customer | null;
  machine: Machine | null;
  machine_history: MachineHistoryEntry[];
  lines: JobLine[];
  hourly_rate: string;
  hours: string;
  labor_amount: string;
  parts_amount: string;
  total_amount: string;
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
