// A work order as it will be once the phone's waiting changes are sent:
// the last answer from the server with the queued changes on top, so the
// technician sees the clock, parts, text, travel and photos they added
// while offline. Pure and tested (tests/projection.test.ts).
//
// Amounts that need the server's prices (travel rows, the totals) stay as
// the server last gave them; queued rows show without an amount.

import type { Job, JobCharge, JobDetail, JobLine, StockPart } from "../shared/jobTypes.ts";
import type { QueueEntry, QueuedBody } from "./queue.ts";

export type PendingPhoto = { id: string; kind: string; caption: string | null; file: Blob };

export type ProjectedJob = {
  detail: JobDetail;
  // Parts whose quantity includes queued material.
  pendingParts: Set<string>;
  // Ids of queued travel rows (the entry id).
  pendingCharges: Set<string>;
  pendingPhotos: PendingPhoto[];
  // The clock, the status or the text include queued presses.
  pendingClock: boolean;
  pendingText: boolean;
};

function json(body: QueuedBody): Record<string, unknown> {
  return body.kind === "json" && body.json !== null && typeof body.json === "object" ? (body.json as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function quantity(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

function money(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2);
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function pressTime(entry: QueueEntry): number {
  const at = text(json(entry.body).at);
  const parsed = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : entry.createdAt;
}

export function projectJob(
  detail: JobDetail,
  entries: QueueEntry[],
  parts: StockPart[],
  userId: string,
): ProjectedJob {
  const jobId = detail.work_order.id;
  const mine = entries
    .filter((entry) => entry.target === jobId && entry.state === "pending")
    .sort((a, b) => a.createdAt - b.createdAt);
  const job = { ...detail.work_order };
  let sessions = [...detail.sessions];
  let lines: JobLine[] = detail.lines.map((line) => ({ ...line }));
  const charges: JobCharge[] = [...detail.charges];
  const pendingParts = new Set<string>();
  const pendingCharges = new Set<string>();
  const pendingPhotos: PendingPhoto[] = [];
  let pendingClock = false;
  let pendingText = false;

  const stopClock = (at: number) => {
    if (!job.timer_started_at) return;
    const started = Date.parse(job.timer_started_at);
    const seconds = Math.max(0, Math.floor((Math.max(at, started) - started) / 1000));
    job.worked_seconds += seconds;
    job.timer_started_at = null;
    sessions = sessions.map((session) =>
      session.started_at && !session.ended_at ? { ...session, ended_at: new Date(Math.max(at, started)).toISOString(), seconds } : session,
    );
  };

  for (const entry of mine) {
    const body = json(entry.body);
    switch (entry.kind) {
      case "start": {
        if (job.status === "completed" || job.status === "invoiced") break;
        if (!job.timer_started_at) {
          const at = new Date(pressTime(entry)).toISOString();
          job.timer_started_at = at;
          sessions = [...sessions, { id: entry.id, user_id: userId, started_at: at, ended_at: null, seconds: 0 }];
        }
        job.assigned_to ??= userId;
        job.status = "in_progress";
        pendingClock = true;
        break;
      }
      case "pause":
        if (job.status === "completed" || job.status === "invoiced") break;
        stopClock(pressTime(entry));
        job.status = "paused";
        pendingClock = true;
        break;
      case "complete": {
        if (job.status === "completed" || job.status === "invoiced") break;
        const at = pressTime(entry);
        stopClock(at);
        const written = text(body.work_text);
        if (written !== null) {
          job.work_text = written;
          pendingText = true;
        }
        job.status = "completed";
        job.completed_at = new Date(at).toISOString();
        job.completed_by = userId;
        pendingClock = true;
        break;
      }
      case "text":
        job.work_text = text(body.work_text);
        pendingText = true;
        break;
      case "withdrawal":
      case "return": {
        const partId = text(body.part_id);
        if (!partId) break;
        const sign = entry.kind === "withdrawal" ? 1 : -1;
        const change = sign * quantity(body.quantity);
        const existing = lines.find((line) => line.part_id === partId);
        if (existing) {
          existing.quantity = round3(existing.quantity + change);
          existing.amount = money(Number(existing.unit_price) * existing.quantity);
        } else if (change > 0) {
          const part = parts.find((each) => each.id === partId);
          const price = part?.unit_price ?? "0";
          lines = [
            ...lines,
            {
              part_id: partId,
              article_number: part?.article_number ?? "",
              name: part?.name ?? "Artikel",
              location: part?.location ?? null,
              unit: part?.unit ?? "st",
              quantity: round3(change),
              unit_price: price,
              amount: money(Number(price) * change),
              lots: [],
            },
          ];
        }
        pendingParts.add(partId);
        lines = lines.filter((line) => line.quantity > 0);
        break;
      }
      case "charge":
        charges.push({
          id: entry.id,
          kind: body.kind as JobCharge["kind"],
          quantity: String(body.quantity ?? ""),
          note: text(body.note),
          user_id: userId,
          created_at: new Date(entry.createdAt).toISOString(),
          unit_price: null,
          amount: null,
        });
        pendingCharges.add(entry.id);
        break;
      case "photo": {
        if (entry.body.kind !== "form") break;
        let file: Blob | null = null;
        let kind = "other";
        let caption: string | null = null;
        for (const field of entry.body.fields) {
          if ("file" in field) file = field.file;
          else if (field.name === "kind") kind = field.value;
          else if (field.name === "caption") caption = field.value || null;
        }
        if (file) pendingPhotos.push({ id: entry.id, kind, caption, file });
        break;
      }
      case "count":
        break;
    }
  }

  return {
    detail: { ...detail, work_order: job, sessions, lines, charges },
    pendingParts,
    pendingCharges,
    pendingPhotos,
    pendingClock,
    pendingText,
  };
}

function countItems(entries: QueueEntry[], countId: string): Record<string, unknown>[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== "count" || entry.target !== countId || entry.state !== "pending") return [];
    const items = json(entry.body).entries;
    return Array.isArray(items) ? (items as Record<string, unknown>[]) : [];
  });
}

/** What the queued counting adds to each line of a stock count, by line. */
export function queuedCounts(entries: QueueEntry[], countId: string): Map<string, number> {
  const added = new Map<string, number>();
  for (const item of countItems(entries, countId)) {
    const line = text(item.line_id);
    if (line) added.set(line, round3((added.get(line) ?? 0) + quantity(item.quantity)));
  }
  return added;
}

/** Parts counted on the phone where the count did not expect them: they
 * get a line of their own when the server has them. */
export function queuedFound(entries: QueueEntry[], countId: string): number {
  return countItems(entries, countId).filter((item) => !text(item.line_id)).length;
}

/** The job list with the queued presses of the clock on top: a job started
 * offline shows as started, one finished offline as done. */
export function projectJobList(jobs: Job[], entries: QueueEntry[], userId: string): Job[] {
  const presses = entries
    .filter((entry) => entry.state === "pending" && (entry.kind === "start" || entry.kind === "pause" || entry.kind === "complete"))
    .sort((a, b) => a.createdAt - b.createdAt);
  if (presses.length === 0) return jobs;
  const byId = new Map(jobs.map((job) => [job.id, { ...job }]));
  for (const entry of presses) {
    const job = byId.get(entry.target);
    if (!job || job.status === "completed" || job.status === "invoiced") continue;
    const at = new Date(pressTime(entry)).toISOString();
    if (entry.kind === "start") {
      // One person works one job at a time: their other running job pauses.
      for (const other of byId.values()) {
        if (other.id !== job.id && other.timer_started_at && other.assigned_to === userId) {
          other.worked_seconds += Math.max(0, Math.floor((Date.parse(at) - Date.parse(other.timer_started_at)) / 1000));
          other.timer_started_at = null;
          other.status = "paused";
        }
      }
      job.timer_started_at ??= at;
      job.assigned_to ??= userId;
      job.status = "in_progress";
    } else {
      if (job.timer_started_at) {
        job.worked_seconds += Math.max(0, Math.floor((Date.parse(at) - Date.parse(job.timer_started_at)) / 1000));
        job.timer_started_at = null;
      }
      job.status = entry.kind === "pause" ? "paused" : "completed";
      if (entry.kind === "complete") job.completed_at = at;
    }
  }
  return jobs.map((job) => byId.get(job.id) ?? job);
}
