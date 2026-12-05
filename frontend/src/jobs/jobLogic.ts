// Pure helpers for the job flow, tested in tests/jobs.test.ts.

import type { ChargeKind, Job, PhotoKind, Priority, StockPart, WorkOrderStatus } from "./types";
import { formatQuantity } from "../workshop/quantities.ts";
import { addDays } from "../workshop/lots.ts";

export const PRIORITY_LABELS: Record<Priority, string> = {
  urgent: "Akut",
  high: "Hög",
  normal: "Normal",
  low: "Låg",
};
export const PRIORITIES: Priority[] = ["urgent", "high", "normal", "low"];
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export const CHARGE_LABELS: Record<ChargeKind, string> = {
  travel_time: "Restid",
  callout: "Framkörning",
  mileage: "Milersättning",
};
export const CHARGE_UNITS: Record<ChargeKind, string> = { travel_time: "h", callout: "st", mileage: "km" };
export const CHARGE_KINDS: ChargeKind[] = ["travel_time", "callout", "mileage"];
// As the backend checks them: most on one row, and the step.
const CHARGE_LIMITS: Record<ChargeKind, number> = { travel_time: 24, callout: 10, mileage: 5000 };
const CHARGE_STEP_TEXT: Record<ChargeKind, string> = {
  travel_time: "Ange restiden i kvartar, t.ex. 1,25.",
  callout: "Ange ett heltal.",
  mileage: "Ange kilometer med högst en decimal.",
};

export const PHOTO_KIND_LABELS: Record<PhotoKind, string> = {
  damage: "Skada",
  nameplate: "Typskylt",
  finished: "Färdigt arbete",
  other: "Övrigt",
};
export const PHOTO_KINDS: PhotoKind[] = ["damage", "nameplate", "finished", "other"];

/** Where a photo's file is served (with the session; it is not public). */
export function photoPath(photo: { work_order_id: string; id: string }): string {
  return `/workshop/work-orders/${photo.work_order_id}/photos/${photo.id}`;
}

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

export type JobDay = "overdue" | "today" | "upcoming" | "unplanned";

/** When the job is planned, compared with today ("2026-12-07"). */
export function jobDay(job: Pick<Job, "planned_date">, today: string): JobDay {
  if (!job.planned_date) return "unplanned";
  if (job.planned_date < today) return "overdue";
  return job.planned_date === today ? "today" : "upcoming";
}

/** Most urgent first, then the earliest day, then the order number. */
export function byUrgency(a: Job, b: Job): number {
  return (
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    (a.planned_date ?? "9999").localeCompare(b.planned_date ?? "9999") ||
    a.order_number.localeCompare(b.order_number, "sv", { numeric: true })
  );
}

/**
 * "Mina jobb": the job whose clock runs, what is planned for today (and
 * late), what comes later, the rest of mine without a day, free jobs, and
 * the last ones done.
 */
export function myJobs(
  jobs: Job[],
  userId: string,
  today: string,
): { running: Job[]; today: Job[]; upcoming: Job[]; unplanned: Job[]; free: Job[]; done: Job[] } {
  const open = jobs.filter((j) => !isClosed(j.status));
  const mine = open.filter((j) => j.assigned_to === userId && !j.timer_started_at);
  const day = (j: Job) => jobDay(j, today);
  return {
    running: open.filter((j) => j.assigned_to === userId && j.timer_started_at).sort(byUrgency),
    today: mine.filter((j) => day(j) === "today" || day(j) === "overdue").sort(byUrgency),
    upcoming: mine
      .filter((j) => day(j) === "upcoming")
      .sort((a, b) => (a.planned_date ?? "").localeCompare(b.planned_date ?? "") || byUrgency(a, b)),
    unplanned: mine.filter((j) => day(j) === "unplanned").sort(byUrgency),
    free: open.filter((j) => j.assigned_to === null).sort(byUrgency),
    done: jobs
      .filter((j) => j.assigned_to === userId && isClosed(j.status))
      .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
      .slice(0, 5),
  };
}

/** "2026-12-07" -> "mån 7 dec"; "Idag" and "Imorgon" for those days. */
export function plannedDayText(planned: string, today: string): string {
  if (planned === today) return "Idag";
  if (planned === addDays(today, 1)) return "Imorgon";
  return new Date(`${planned}T12:00:00Z`).toLocaleDateString("sv-SE", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** The planned day on a job: "Planerad idag", or "Försenad, planerad tor
 * 3 dec." in red for a job still open after its day. */
export function plannedText(
  job: Pick<Job, "planned_date" | "status">,
  today: string,
): { text: string; late: boolean } | null {
  if (!job.planned_date) return null;
  const day = plannedDayText(job.planned_date, today).toLowerCase();
  const late = !isClosed(job.status) && job.planned_date < today;
  return { text: `${late ? "Försenad, planerad" : "Planerad"} ${day}`, late };
}

/**
 * A travel row's quantity as typed (comma or point), or the problem with
 * it, by the backend's rules: travel in quarter hours, whole call-outs,
 * kilometres with one decimal.
 */
export function parseChargeQuantity(kind: ChargeKind, text: string): { quantity: number } | { problem: string } {
  const value = Number(text.trim().replace(",", "."));
  if (!text.trim() || !Number.isFinite(value) || value <= 0) return { problem: "Ange ett antal större än noll." };
  if (value > CHARGE_LIMITS[kind]) {
    return { problem: `Högst ${CHARGE_LIMITS[kind]} ${CHARGE_UNITS[kind]} på en rad.` };
  }
  const step = kind === "travel_time" ? 4 : kind === "callout" ? 1 : 10;
  if (Math.abs(value * step - Math.round(value * step)) > 1e-9) return { problem: CHARGE_STEP_TEXT[kind] };
  return { quantity: value };
}

/** "1.50" h -> "1,5 h"; "84.50" km -> "84,5 km". */
export function formatCharge(kind: ChargeKind, quantity: string | number): string {
  return `${Number(quantity).toLocaleString("sv-SE", { maximumFractionDigits: 2 })} ${CHARGE_UNITS[kind]}`;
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
  charges?: { kind: ChargeKind; quantity: string; note: string | null; unit_price: string | null; amount: string | null }[];
  total: string;
}): string {
  return [
    `Arbetsorder ${input.orderNumber}`,
    `Kund: ${input.customer}`,
    `Maskin: ${input.machine}`,
    `Utfört arbete: ${input.workText?.trim() || "–"}`,
    `Arbete: ${formatHours(input.hours)} à ${formatMoney(input.rate)} = ${formatMoney(input.labor)}`,
    ...(input.charges ?? []).map(
      (c) =>
        `${CHARGE_LABELS[c.kind]}${c.note ? ` (${c.note})` : ""} ${formatCharge(c.kind, c.quantity)}` +
        (c.unit_price !== null && c.amount !== null
          ? ` à ${formatMoney(c.unit_price)} = ${formatMoney(c.amount)}`
          : " – pris saknas"),
    ),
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
    // Not started yet: the most urgent and earliest planned first.
    waiting: jobs.filter((j) => j.status === "open").sort(byUrgency),
    invoiced: jobs
      .filter((j) => j.status === "invoiced")
      .sort((a, b) => (b.invoiced_at ?? "").localeCompare(a.invoiced_at ?? ""))
      .slice(0, 10),
  };
}
