// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { InvoiceBasis, Job, JobDetail, StockPart } from "../src/shared/jobTypes.ts";
import type { StockCountDetail, StockCountLine } from "../src/shared/types.ts";
import { projectJob, projectJobList, queuedCounts, queuedFound } from "../src/offline/projection.ts";
import type { QueueEntry, QueueKind, QueuedBody } from "../src/offline/queue.ts";
import { withQueuedCounts } from "../src/warehouse/stockCounts.ts";

const JOB = "job-1";
const ME = "tech-1";
const T0 = Date.UTC(2026, 11, 6, 8, 0);

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB,
    order_number: "1001",
    description: "Gnissel",
    status: "open",
    created_at: new Date(T0 - 86_400_000).toISOString(),
    machine_id: null,
    assigned_to: ME,
    work_text: "",
    priority: "normal",
    planned_date: null,
    timer_started_at: null,
    worked_seconds: 0,
    billed_hours: null,
    hourly_rate: null,
    completed_at: null,
    completed_by: null,
    invoiced_at: null,
    invoiced_by: null,
    ...overrides,
  };
}

function detail(overrides: Partial<Job> = {}, rest: Partial<JobDetail> = {}): JobDetail {
  return {
    work_order: job(overrides),
    customer: null,
    machine: null,
    machine_history: [],
    lines: [],
    sessions: [],
    charges: [],
    photos: [],
    text_versions: [],
    hourly_rate: "895.00",
    hours: "0.25",
    labor_amount: "223.75",
    parts_amount: "0.00",
    charges_amount: "0.00",
    unpriced_charges: 0,
    total_amount: "223.75",
    basis: {} as InvoiceBasis,
    ...rest,
  };
}

let sequence = 0;
function entry(kind: QueueKind, minutes: number, body: QueuedBody = { kind: "none" }, target = JOB): QueueEntry {
  sequence += 1;
  const createdAt = T0 + minutes * 60_000;
  const timed =
    kind === "start" || kind === "pause" || kind === "complete"
      ? { kind: "json" as const, json: { ...(body.kind === "json" ? (body.json as object) : {}), at: new Date(createdAt).toISOString() } }
      : body;
  return {
    id: `key-${sequence}`,
    userId: ME,
    kind,
    method: "POST",
    path: "/x",
    body: timed,
    createdAt,
    target,
    state: "pending",
    attempts: 0,
  };
}

const PART: StockPart = {
  id: "part-1",
  article_number: "10-4410",
  name: "Bromsskiva fram",
  stock_quantity: 4,
  unit: "st",
  whole_units: true,
  unit_price: "1450.00",
};

describe("projectJob", () => {
  it("shows the server's job unchanged when nothing waits", () => {
    const server = detail();
    const shown = projectJob(server, [], [], ME);
    assert.deepEqual(shown.detail, server);
    assert.equal(shown.pendingClock, false);
  });

  it("runs the clock from the press of Påbörja and stops it at Pausa", () => {
    const started = projectJob(detail(), [entry("start", 0)], [], ME);
    assert.equal(started.detail.work_order.status, "in_progress");
    assert.equal(started.detail.work_order.timer_started_at, new Date(T0).toISOString());
    assert.equal(started.detail.sessions.length, 1);
    assert.ok(started.pendingClock);

    const paused = projectJob(detail(), [entry("start", 0), entry("pause", 45)], [], ME);
    assert.equal(paused.detail.work_order.status, "paused");
    assert.equal(paused.detail.work_order.timer_started_at, null);
    assert.equal(paused.detail.work_order.worked_seconds, 45 * 60);
    assert.equal(paused.detail.sessions[0]?.seconds, 45 * 60);
  });

  it("finishes the job with Klar, its time and text", () => {
    const shown = projectJob(
      detail(),
      [entry("start", 0), entry("complete", 30, { kind: "json", json: { work_text: "Bytt skivor" } })],
      [],
      ME,
    );
    assert.equal(shown.detail.work_order.status, "completed");
    assert.equal(shown.detail.work_order.worked_seconds, 30 * 60);
    assert.equal(shown.detail.work_order.work_text, "Bytt skivor");
    assert.equal(shown.detail.work_order.completed_at, new Date(T0 + 30 * 60_000).toISOString());
  });

  it("ignores presses on a job the server already closed", () => {
    const shown = projectJob(detail({ status: "completed" }), [entry("start", 0)], [], ME);
    assert.equal(shown.detail.work_order.status, "completed");
    assert.equal(shown.detail.work_order.timer_started_at, null);
  });

  it("adds material taken offline to its line, or as a new line", () => {
    const withdrawal = (quantity: number) =>
      entry("withdrawal", 1, { kind: "json", json: { part_id: PART.id, work_order_id: JOB, quantity } });
    const added = projectJob(detail(), [withdrawal(2)], [PART], ME);
    assert.deepEqual(
      added.detail.lines.map((line) => [line.name, line.quantity, line.amount]),
      [["Bromsskiva fram", 2, "2900.00"]],
    );
    assert.ok(added.pendingParts.has(PART.id));

    const existing = detail(
      {},
      {
        lines: [
          { part_id: PART.id, article_number: "10-4410", name: "Bromsskiva fram", location: "14B", unit: "st", quantity: 1, unit_price: "1450.00", amount: "1450.00" },
        ],
      },
    );
    const more = projectJob(existing, [withdrawal(1)], [PART], ME);
    assert.equal(more.detail.lines[0]?.quantity, 2);
    const back = projectJob(existing, [entry("return", 2, { kind: "json", json: { part_id: PART.id, work_order_id: JOB, quantity: 1 } })], [PART], ME);
    assert.deepEqual(back.detail.lines, []);
  });

  it("shows the latest text, travel and photos waiting", () => {
    const form: QueuedBody = {
      kind: "form",
      fields: [
        { name: "file", file: new Blob(["jpeg"]), fileName: "a.jpg" },
        { name: "kind", value: "damage" },
        { name: "caption", value: "Spricka" },
      ],
    };
    const shown = projectJob(
      detail({ work_text: "Från servern" }),
      [
        entry("text", 1, { kind: "json", json: { work_text: "Första" } }),
        entry("text", 2, { kind: "json", json: { work_text: "Andra" } }),
        entry("charge", 3, { kind: "json", json: { kind: "mileage", quantity: 12.5, note: null } }),
        entry("photo", 4, form),
      ],
      [],
      ME,
    );
    assert.equal(shown.detail.work_order.work_text, "Andra");
    assert.ok(shown.pendingText);
    assert.equal(shown.detail.charges.length, 1);
    assert.equal(shown.detail.charges[0]?.amount, null);
    assert.ok(shown.pendingCharges.has(shown.detail.charges[0]?.id ?? ""));
    assert.deepEqual(
      shown.pendingPhotos.map((photo) => [photo.kind, photo.caption]),
      [["damage", "Spricka"]],
    );
  });

  it("leaves out other jobs' and refused changes", () => {
    const other = entry("start", 0, { kind: "none" }, "job-2");
    const refused = { ...entry("pause", 1), state: "failed" as const };
    const shown = projectJob(detail(), [other, refused], [], ME);
    assert.equal(shown.detail.work_order.status, "open");
  });
});

describe("projectJobList", () => {
  it("shows a job started offline as started and pauses the one running before", () => {
    const running = job({ id: "job-2", status: "in_progress", timer_started_at: new Date(T0 - 600_000).toISOString() });
    const shown = projectJobList([job(), running], [entry("start", 0)], ME);
    assert.equal(shown[0]?.status, "in_progress");
    assert.equal(shown[1]?.status, "paused");
    assert.equal(shown[1]?.worked_seconds, 600);
  });

  it("shows a job finished offline as done", () => {
    const shown = projectJobList([job()], [entry("start", 0), entry("complete", 20)], ME);
    assert.equal(shown[0]?.status, "completed");
    assert.equal(shown[0]?.worked_seconds, 20 * 60);
  });
});

describe("counting offline", () => {
  const COUNT = "count-1";
  const counting = (items: unknown[]) => entry("count", 1, { kind: "json", json: { entries: items } }, COUNT);

  it("adds what was counted to each line, and counts parts found elsewhere", () => {
    const entries = [
      counting([{ line_id: "l1", quantity: 2 }, { line_id: "l2", quantity: 1.5 }]),
      counting([{ line_id: "l1", quantity: -1 }, { part_id: "p", location_id: "loc", quantity: 1 }]),
    ];
    assert.deepEqual([...queuedCounts(entries, COUNT)], [["l1", 1], ["l2", 1.5]]);
    assert.equal(queuedFound(entries, COUNT), 1);
    assert.equal(queuedCounts(entries, "another").size, 0);
  });

  it("shows the counted quantity and difference on the count", () => {
    const line = (id: string, counted: number | null, expected: number | null) =>
      ({ id, counted, expected, difference: counted !== null && expected !== null ? counted - expected : null }) as StockCountLine;
    const count = {
      lines: [line("l1", null, 4), line("l2", 2, null)],
      counted_count: 1,
      counted_by_you: false,
    } as StockCountDetail;

    const shown = withQueuedCounts(count, new Map([["l1", 3], ["l2", 1]]));
    assert.deepEqual(
      shown.lines.map((each) => [each.counted, each.difference]),
      [
        [3, -1],
        [3, null],
      ],
    );
    assert.equal(shown.counted_count, 2);
    assert.equal(shown.counted_by_you, true);
    assert.equal(withQueuedCounts(count, new Map()), count);
  });
});
