// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  billableHours,
  elapsedSeconds,
  findParts,
  formatClock,
  formatHours,
  formatMoney,
  invoiceText,
  jobDay,
  myJobs,
  parseChargeQuantity,
  photoPath,
  plannedDayText,
  plannedText,
  officeGroups,
  telHref,
} from "../src/jobs/jobLogic.ts";
import type { Job, StockPart } from "../src/jobs/types.ts";

function job(overrides: Partial<Job>): Job {
  return {
    id: "j", order_number: "1001", description: null, status: "open",
    created_at: "2026-12-05T08:00:00Z", machine_id: null, assigned_to: null,
    work_text: null, priority: "normal", planned_date: null,
    timer_started_at: null, worked_seconds: 0, billed_hours: null,
    completed_at: null, completed_by: null, invoiced_at: null, invoiced_by: null,
    ...overrides,
  };
}

describe("time", () => {
  it("adds the running interval to finished ones", () => {
    const now = Date.parse("2026-12-05T10:00:00Z");
    assert.equal(elapsedSeconds({ worked_seconds: 60, timer_started_at: "2026-12-05T09:59:00Z" }, now), 120);
    assert.equal(elapsedSeconds({ worked_seconds: 60, timer_started_at: null }, now), 60);
  });

  it("formats the clock", () => {
    assert.equal(formatClock(0), "00:00:00");
    assert.equal(formatClock(3725), "01:02:05");
  });

  it("bills every started quarter, at least one", () => {
    assert.equal(billableHours(0), 0.25);
    assert.equal(billableHours(900), 0.25);
    assert.equal(billableHours(901), 0.5);
    assert.equal(billableHours(3700), 1.25);
  });
});

describe("formatting", () => {
  it("uses Swedish numbers", () => {
    assert.equal(formatHours("1.25"), "1,25 h");
    assert.equal(formatMoney("1450.00").replace(/\s/g, " "), "1 450 kr");
    assert.equal(formatMoney("99.5"), "99,50 kr");
  });

  it("makes a dialable phone link", () => {
    assert.equal(telHref("070-174 06 11"), "tel:0701740611");
  });
});

describe("findParts", () => {
  const parts: StockPart[] = [
    { id: "a", article_number: "10-4410", name: "Bromsskiva fram", stock_quantity: 4, location: "14B", aliases: ["7350012440109"] },
    { id: "b", article_number: "10-4415", name: "Bromsbelägg sats fram", stock_quantity: 6, location: "14B" },
    { id: "c", article_number: "90-0825", name: "Skruv M8x25", stock_quantity: 200, location: "1A" },
  ];

  it("finds exactly one part by scanned barcode or article number", () => {
    assert.deepEqual(findParts(parts, " 7350012440109 ").map((p) => p.id), ["a"]);
    assert.deepEqual(findParts(parts, "90-0825").map((p) => p.id), ["c"]);
  });

  it("searches names and shelves", () => {
    assert.deepEqual(findParts(parts, "broms").map((p) => p.id), ["a", "b"]);
    assert.deepEqual(findParts(parts, "14b").map((p) => p.id), ["a", "b"]);
    assert.deepEqual(findParts(parts, ""), []);
  });
});

describe("myJobs", () => {
  const today = "2026-12-07";

  it("puts the running job first, then today, upcoming, undated, free and done", () => {
    const jobs = [
      job({ id: "today", assigned_to: "me", planned_date: today, order_number: "1001" }),
      job({ id: "running", assigned_to: "me", status: "in_progress", timer_started_at: "2026-12-07T07:00:00Z" }),
      job({ id: "late", assigned_to: "me", status: "paused", planned_date: "2026-12-04", order_number: "1003" }),
      job({ id: "later", assigned_to: "me", planned_date: "2026-12-09" }),
      job({ id: "sooner", assigned_to: "me", planned_date: "2026-12-08", priority: "low" }),
      job({ id: "undated", assigned_to: "me" }),
      job({ id: "free", assigned_to: null }),
      job({ id: "theirs", assigned_to: "other", planned_date: today }),
      job({ id: "done", assigned_to: "me", status: "completed", completed_at: "2026-12-05T09:00:00Z" }),
    ];
    const groups = myJobs(jobs, "me", today);
    assert.deepEqual(groups.running.map((j) => j.id), ["running"]);
    assert.deepEqual(groups.today.map((j) => j.id), ["late", "today"]);
    assert.deepEqual(groups.upcoming.map((j) => j.id), ["sooner", "later"]);
    assert.deepEqual(groups.unplanned.map((j) => j.id), ["undated"]);
    assert.deepEqual(groups.free.map((j) => j.id), ["free"]);
    assert.deepEqual(groups.done.map((j) => j.id), ["done"]);
  });

  it("puts the most urgent of a day first", () => {
    const jobs = [
      job({ id: "normal", assigned_to: "me", planned_date: today, order_number: "1001" }),
      job({ id: "urgent", assigned_to: "me", planned_date: today, priority: "urgent", order_number: "1009" }),
      job({ id: "high", assigned_to: "me", planned_date: today, priority: "high", order_number: "1005" }),
    ];
    assert.deepEqual(myJobs(jobs, "me", today).today.map((j) => j.id), ["urgent", "high", "normal"]);
  });

  it("tells the day of a job", () => {
    assert.equal(jobDay({ planned_date: null }, today), "unplanned");
    assert.equal(jobDay({ planned_date: "2026-12-06" }, today), "overdue");
    assert.equal(jobDay({ planned_date: today }, today), "today");
    assert.equal(jobDay({ planned_date: "2026-12-08" }, today), "upcoming");
    assert.equal(plannedDayText(today, today), "Idag");
    assert.equal(plannedDayText("2026-12-08", today), "Imorgon");
    assert.match(plannedDayText("2026-12-10", today), /10 dec/);
  });
});

describe("travel rows", () => {
  it("accepts quantities as the backend does", () => {
    assert.deepEqual(parseChargeQuantity("travel_time", "1,25"), { quantity: 1.25 });
    assert.deepEqual(parseChargeQuantity("callout", "1"), { quantity: 1 });
    assert.deepEqual(parseChargeQuantity("mileage", "84.5"), { quantity: 84.5 });
  });

  it("refuses what the backend refuses", () => {
    for (const [kind, text] of [
      ["travel_time", "0,3"], ["travel_time", "25"], ["callout", "1,5"], ["callout", "11"],
      ["mileage", "12,25"], ["mileage", "5001"], ["mileage", "0"], ["mileage", ""], ["mileage", "abc"],
    ] as const) {
      assert.ok("problem" in parseChargeQuantity(kind, text), `${kind} ${text}`);
    }
  });
});

describe("plannedText", () => {
  it("says the day in words, and that an open job is late", () => {
    assert.equal(plannedText(job({ planned_date: null }), "2026-12-05"), null);
    assert.deepEqual(plannedText(job({ planned_date: "2026-12-05" }), "2026-12-05"), { text: "Planerad idag", late: false });
    assert.deepEqual(plannedText(job({ planned_date: "2026-12-06" }), "2026-12-05"), { text: "Planerad imorgon", late: false });
    const late = plannedText(job({ planned_date: "2026-12-03", status: "paused" }), "2026-12-05");
    assert.equal(late?.late, true);
    assert.match(late?.text ?? "", /^Försenad, planerad tors? 3 dec/);
    assert.equal(plannedText(job({ planned_date: "2026-12-03", status: "completed" }), "2026-12-05")?.late, false);
  });
});

describe("photos", () => {
  it("are served under their work order", () => {
    assert.equal(photoPath({ work_order_id: "w1", id: "p1" }), "/workshop/work-orders/w1/photos/p1");
  });
});

describe("invoiceText", () => {
  it("lists labour, parts and total", () => {
    const text = invoiceText({
      orderNumber: "1001", customer: "Ekholms Åkeri AB", machine: "MK-0877 Scania R450",
      workText: "Bytt skivor.", hours: "1.25", rate: "895", labor: "1118.75",
      lines: [{ name: "Bromsskiva fram", article_number: "10-4410", quantity: 2, unit_price: "1450", amount: "2900" }],
      total: "4018.75",
    });
    assert.match(text, /^Arbetsorder 1001$/m);
    assert.match(text, /Arbete: 1,25 h/);
    assert.match(text, /Bromsskiva fram \(10-4410\) 2 st/);
    assert.match(text, /Summa exkl\. moms: 4.018,75 kr/);
    assert.doesNotMatch(text, /Restid|Milersättning/);
  });

  it("lists travel rows, and says when a row has no price", () => {
    const text = invoiceText({
      orderNumber: "1002", customer: "Ekholms Åkeri AB", machine: "MK-0877 Scania R450",
      workText: null, hours: "1", rate: "895", labor: "895",
      lines: [],
      charges: [
        { kind: "travel_time", quantity: "0.50", note: "Till Kumla", unit_price: "895", amount: "447.50" },
        { kind: "mileage", quantity: "84.50", note: null, unit_price: null, amount: null },
      ],
      total: "1342.50",
    });
    assert.match(text, /^Restid \(Till Kumla\) 0,5 h à 895 kr = 447,50 kr$/m);
    assert.match(text, /^Milersättning 84,5 km – pris saknas$/m);
  });
});

describe("officeGroups", () => {
  it("puts finished jobs to invoice first, oldest first, and sorts order numbers numerically", () => {
    const groups = officeGroups([
      job({ id: "a", order_number: "1010", status: "open" }),
      job({ id: "b", order_number: "999", status: "open" }),
      job({ id: "c", status: "completed", completed_at: "2026-12-05T12:00:00Z" }),
      job({ id: "d", status: "completed", completed_at: "2026-12-04T12:00:00Z" }),
      job({ id: "e", status: "paused" }),
      job({ id: "f", status: "invoiced", invoiced_at: "2026-12-05T09:00:00Z" }),
    ]);
    assert.deepEqual(groups.toInvoice.map((j) => j.id), ["d", "c"]);
    assert.deepEqual(groups.waiting.map((j) => j.id), ["b", "a"]);
    assert.deepEqual(groups.active.map((j) => j.id), ["e"]);
    assert.deepEqual(groups.invoiced.map((j) => j.id), ["f"]);
  });
});
