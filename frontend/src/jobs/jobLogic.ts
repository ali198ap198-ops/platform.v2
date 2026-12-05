// Pure helpers for the job flow, tested in tests/jobs.test.ts.

import type { Job, StockPart, WorkOrderStatus } from "./types";
import { formatQuantity } from "../workshop/quantities.ts";

export const STATUS_LABELS: Record<WorkOrderStatus, string> = {
  open: "Ny",
  in_progress: "Pågår",
  paused: "Pausad",
  completed: "Klar att fakturera",
  invoiced: "Fakturerad",
};

export function isClosed(status: WorkOrderStatus): boolean {
  return status === "completed" || status === "invoiced";
}

/** Worked seconds: finished intervals plus the running one. */
export function elapsedSeconds(job: Pick<Job, "worked_seconds" | "timer_started_at">, now: number): number {
  let seconds = job.worked_seconds ?? 0;
  if (job.timer_started_at) {
    seconds += Math.max(0, Math.floor((now - Date.parse(job.timer_started_at)) / 1000));
  }
  return seconds;
}

/** 3725 -> "01:02:05". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** Hours to bill, as the backend counts them: every started quarter, at least one. */
export function billableHours(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 900)) / 4;
}

/** "1.25" -> "1,25 h"; numbers as Swedish decimals. */
export function formatHours(hours: string | number | null): string {
  if (hours === null || hours === "") return "–";
  const value = Number(hours);
  return `${value.toLocaleString("sv-SE", { maximumFractionDigits: 2 })} h`;
}

/** "1450.00" -> "1 450 kr" (no decimals when there are none). */
export function formatMoney(amount: string | number): string {
  const value = Number(amount);
  return `${value.toLocaleString("sv-SE", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  })} kr`;
}

function normalize(value: string): string {
  return value.trim().toUpperCase();
}

export type CodeMatch = {
  part: StockPart;
  // Units one scan means: a package barcode's factor, otherwise 1.
  quantity: number;
  // The package the code is printed on, if any ("kartong").
  package: string | null;
};

/**
 * The part a scanned or typed code identifies exactly: a barcode (with its
 * package factor), the article number or an active alias. Null when the
 * code is not exactly one of them.
 */
export function partForCode(parts: StockPart[], code: string): CodeMatch | null {
  const q = normalize(code);
  if (!q) return null;
  for (const part of parts) {
    const barcode = (part.barcodes ?? []).find((item) => normalize(item.code) === q);
    if (barcode) return { part, quantity: barcode.factor, package: barcode.package };
  }
  const part = parts.find(
    (item) =>
      normalize(item.article_number) === q ||
      (item.aliases ?? []).some((alias) => normalize(alias) === q),
  );
  return part ? { part, quantity: 1, package: null } : null;
}

/**
 * Parts matching what was typed or scanned. An exact barcode, article
 * number or alias gives that part only; otherwise name, number or shelf
 * containing the text, at most `limit`.
 */
export function findParts(parts: StockPart[], query: string, limit = 6): StockPart[] {
  const q = normalize(query);
  if (!q) return [];
  const exact = partForCode(parts, query);
  if (exact) return [exact.part];
  return parts
    .filter((part) =>
      normalize(`${part.name} ${part.article_number} ${part.location ?? ""}`).includes(q),
    )
    .slice(0, limit);
}

/** Jobs for "Mina jobb": mine first by status, then free ones. */
export function myJobs(jobs: Job[], userId: string): { mine: Job[]; free: Job[]; done: Job[] } {
  const order: Record<WorkOrderStatus, number> = {
    in_progress: 0, paused: 1, open: 2, completed: 3, invoiced: 4,
  };
  const byStatus = (a: Job, b: Job) =>
    order[a.status] - order[b.status] || a.order_number.localeCompare(b.order_number, "sv");
  return {
    mine: jobs.filter((j) => j.assigned_to === userId && !isClosed(j.status)).sort(byStatus),
    free: jobs.filter((j) => j.assigned_to === null && !isClosed(j.status)).sort(byStatus),
    done: jobs
      .filter((j) => j.assigned_to === userId && isClosed(j.status))
      .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
      .slice(0, 5),
  };
}

/** Text for the invoice basis, to paste into the invoicing system. */
export function invoiceText(input: {
  orderNumber: string;
  customer: string;
  machine: string;
  workText: string | null;
  hours: string;
  rate: string;
  labor: string;
  lines: {
    name: string;
    article_number: string;
    quantity: number;
    unit?: string;
    unit_price: string;
    amount: string;
  }[];
  total: string;
}): string {
  return [
    `Arbetsorder ${input.orderNumber}`,
    `Kund: ${input.customer}`,
    `Maskin: ${input.machine}`,
    `Utfört arbete: ${input.workText?.trim() || "–"}`,
    `Arbete: ${formatHours(input.hours)} à ${formatMoney(input.rate)} = ${formatMoney(input.labor)}`,
    ...input.lines.map(
      (l) =>
        `${l.name} (${l.article_number}) ${formatQuantity(l.quantity, l.unit ?? "st")} à ${formatMoney(l.unit_price)} = ${formatMoney(l.amount)}`,
    ),
    `Summa exkl. moms: ${formatMoney(input.total)}`,
  ].join("\n");
}

/** Phone number for a tel: link: digits and a leading plus only. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

export function mapsHref(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** The office's lists: finished first (to invoice), then running, new, and the last invoiced. */
export function officeGroups(jobs: Job[]): {
  toInvoice: Job[];
  active: Job[];
  waiting: Job[];
  invoiced: Job[];
} {
  const byNumber = (a: Job, b: Job) => a.order_number.localeCompare(b.order_number, "sv", { numeric: true });
  return {
    toInvoice: jobs
      .filter((j) => j.status === "completed")
      .sort((a, b) => (a.completed_at ?? "").localeCompare(b.completed_at ?? "")),
    active: jobs.filter((j) => j.status === "in_progress" || j.status === "paused").sort(byNumber),
    waiting: jobs.filter((j) => j.status === "open").sort(byNumber),
    invoiced: jobs
      .filter((j) => j.status === "invoiced")
      .sort((a, b) => (b.invoiced_at ?? "").localeCompare(a.invoiced_at ?? ""))
      .slice(0, 10),
  };
}
