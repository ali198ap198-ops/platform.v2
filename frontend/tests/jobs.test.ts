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
  myJobs,
  officeGroups,
  telHref,
} from "../src/jobs/jobLogic.ts";
import type { Job, StockPart } from "../src/jobs/types.ts";

function job(overrides: Partial<Job>): Job {
  return {
    id: "j", order_number: "1001", description: null, status: "open",
    created_at: "2026-12-05T08:00:00Z", machine_id: null, assigned_to: null,
    work_text: null, timer_started_at: null, worked_seconds: 0, billed_hours: null,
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
  it("splits mine, free and recently done", () => {
    const jobs = [
      job({ id: "1", assigned_to: "me", status: "open", order_number: "1001" }),
      job({ id: "2", assigned_to: "me", status: "in_progress", order_number: "1002" }),
      job({ id: "3", assigned_to: null, status: "open" }),
      job({ id: "4", assigned_to: "other", status: "open" }),
      job({ id: "5", assigned_to: "me", status: "completed", completed_at: "2026-12-05T09:00:00Z" }),
    ];
    const { mine, free, done } = myJobs(jobs, "me");
    assert.deepEqual(mine.map((j) => j.id), ["2", "1"]);
    assert.deepEqual(free.map((j) => j.id), ["3"]);
    assert.deepEqual(done.map((j) => j.id), ["5"]);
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
