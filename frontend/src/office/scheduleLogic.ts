// The technicians' schedule: a week with one row per technician and one
// column per day, built from each job's planned day and technician. Pure,
// so tests/schedule.test.ts can check it.

import { addDays } from "../shared/lots.ts";
import { byUrgency, isClosed } from "../shared/jobLogic.ts";
import type { Job } from "../shared/jobTypes.ts";

const WEEKDAYS = ["mån", "tis", "ons", "tors", "fre", "lör", "sön"];
const MONTHS = ["jan", "feb", "mars", "april", "maj", "juni", "juli", "aug", "sep", "okt", "nov", "dec"];

// The row of jobs without a technician.
export const UNASSIGNED = "";

function utc(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

/** The Monday of the week the day is in. */
export function weekStart(iso: string): string {
  const weekday = (utc(iso).getUTCDay() + 6) % 7;
  return addDays(iso, -weekday);
}

/** The ISO 8601 week number, as Swedish calendars show it. */
export function weekNumber(iso: string): number {
  const date = utc(iso);
  const thursday = addDays(iso, 3 - ((date.getUTCDay() + 6) % 7));
  const firstThursday = utc(`${thursday.slice(0, 4)}-01-04`);
  const start = addDays(firstThursday.toISOString().slice(0, 10), -((firstThursday.getUTCDay() + 6) % 7));
  return Math.round((utc(thursday).getTime() - utc(start).getTime()) / (7 * 86_400_000)) + 1;
}

/** The week to open on: this week, or next week on a Saturday or Sunday. */
export function startWeek(today: string): string {
  const weekday = (utc(today).getUTCDay() + 6) % 7;
  return weekday >= 5 ? addDays(weekStart(today), 7) : weekStart(today);
}

/** The days shown: Monday to Friday, or the whole week. */
export function weekDays(start: string, weekend: boolean): string[] {
  return Array.from({ length: weekend ? 7 : 5 }, (_, index) => addDays(start, index));
}

/** "mån 21/12" */
export function dayLabel(iso: string): string {
  const date = utc(iso);
  return `${WEEKDAYS[(date.getUTCDay() + 6) % 7]} ${date.getUTCDate()}/${date.getUTCMonth() + 1}`;
}

/** "Vecka 52 · 21–25 dec 2026", or across months "29 dec – 2 jan 2027". */
export function weekTitle(days: string[]): string {
  const first = utc(days[0]!);
  const last = utc(days[days.length - 1]!);
  const month = (date: Date) => MONTHS[date.getUTCMonth()];
  const range =
    first.getUTCMonth() === last.getUTCMonth()
      ? `${first.getUTCDate()}–${last.getUTCDate()} ${month(last)}`
      : `${first.getUTCDate()} ${month(first)} – ${last.getUTCDate()} ${month(last)}`;
  return `Vecka ${weekNumber(days[0]!)} · ${range} ${last.getUTCFullYear()}`;
}

/** The key of one cell: technician (UNASSIGNED for none) and day. */
export function cellKey(personId: string | null, day: string): string {
  return `${personId ?? UNASSIGNED}|${day}`;
}

/** The week's jobs in their cells, most urgent first. A job of someone
 * who is not in the rows (no longer a technician) is in `others`. */
export function scheduleCells(
  jobs: Job[],
  days: string[],
  people: string[],
): { cells: Map<string, Job[]>; others: string[] } {
  const shown = new Set(days);
  const known = new Set(people);
  const cells = new Map<string, Job[]>();
  const others = new Set<string>();
  for (const job of [...jobs].sort(byUrgency)) {
    if (!job.planned_date || !shown.has(job.planned_date)) continue;
    if (job.assigned_to && !known.has(job.assigned_to)) others.add(job.assigned_to);
    const key = cellKey(job.assigned_to, job.planned_date);
    cells.set(key, [...(cells.get(key) ?? []), job]);
  }
  return { cells, others: [...others] };
}

/** What is still to plan: open jobs without a day, and open jobs whose
 * day has passed (late) and is before the week shown, where they would
 * not be seen. Late first, then the most urgent. */
export function toPlan(jobs: Job[], today: string, shownFrom: string = today): { job: Job; late: boolean }[] {
  const before = shownFrom < today ? shownFrom : today;
  return jobs
    .filter((job) => !isClosed(job.status) && (!job.planned_date || job.planned_date < before))
    .map((job) => ({ job, late: Boolean(job.planned_date) }))
    .sort((a, b) => Number(b.late) - Number(a.late) || byUrgency(a.job, b.job));
}

/** How many open jobs each technician has on each day, for the day
 * headers: "3 jobb". */
export function dayLoad(jobs: Job[], day: string): number {
  return jobs.filter((job) => job.planned_date === day && !isClosed(job.status)).length;
}

export type DaySheetsResult = { sent: { user_id: string; email: string; orders: string[] }[]; unassigned: number };

function listed(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} och ${names[names.length - 1]}`;
}

/** What "Skicka dagens arbetsordrar" did, in one sentence or two:
 * "Arbetsordrarna för tis 22/12 är skickade till Patrik (2) och Sara (1)." */
export function daySheetsText(day: string, sent: { name: string; jobs: number }[], unassigned: number, mode: string): string {
  const label = dayLabel(day);
  const parts: string[] = [];
  if (sent.length === 0) parts.push(`Ingen tekniker har jobb ${label}.`);
  else parts.push(`Arbetsordrarna för ${label} är skickade till ${listed(sent.map((each) => `${each.name} (${each.jobs})`))}.`);
  if (unassigned) parts.push(`${unassigned} jobb saknar tekniker och skickades inte.`);
  if (mode === "log" && sent.length) parts.push("Testläge: mejlen skrevs bara till serverns logg.");
  return parts.join(" ");
}
