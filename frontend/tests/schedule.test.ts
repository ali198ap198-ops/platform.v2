// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { startWeek, cellKey, dayLabel, dayLoad, daySheetsText, scheduleCells, toPlan, weekDays, weekNumber, weekStart, weekTitle } from "../src/office/scheduleLogic.ts";
import type { Job } from "../src/shared/jobTypes.ts";

const job = (extra: Partial<Job>): Job =>
  ({
    id: extra.order_number ?? "x", order_number: "1000", description: null, status: "open", created_at: "",
    machine_id: null, assigned_to: null, work_text: null, priority: "normal", planned_date: null,
    timer_started_at: null, worked_seconds: 0, billed_hours: null, hourly_rate: null, completed_at: null,
    completed_by: null, invoiced_at: null, invoiced_by: null, ...extra,
  }) as Job;

describe("Schema", () => {
  it("knows weeks as Swedish calendars show them", () => {
    assert.equal(weekStart("2026-12-20"), "2026-12-14");
    assert.equal(weekStart("2026-12-21"), "2026-12-21");
    assert.equal(weekNumber("2026-12-21"), 52);
    assert.equal(weekNumber("2026-12-28"), 53);
    assert.equal(weekNumber("2027-01-04"), 1);
    assert.equal(weekNumber("2026-01-01"), 1);
    assert.deepEqual(weekDays("2026-12-21", false), ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
    assert.equal(weekDays("2026-12-21", true).length, 7);
    assert.equal(dayLabel("2026-12-22"), "tis 22/12");
    assert.equal(weekTitle(weekDays("2026-12-21", false)), "Vecka 52 · 21–25 dec 2026");
    assert.equal(weekTitle(weekDays("2026-12-28", true)), "Vecka 53 · 28 dec – 3 jan 2027");
  });

  it("puts each job in its technician's day, most urgent first", () => {
    const days = weekDays("2026-12-21", false);
    const jobs = [
      job({ order_number: "1001", assigned_to: "p", planned_date: "2026-12-22" }),
      job({ order_number: "1002", assigned_to: "p", planned_date: "2026-12-22", priority: "urgent" }),
      job({ order_number: "1003", planned_date: "2026-12-23" }),
      job({ order_number: "1004", assigned_to: "gone", planned_date: "2026-12-21" }),
      job({ order_number: "1005", assigned_to: "p", planned_date: "2026-12-30" }),
    ];
    const { cells, others } = scheduleCells(jobs, days, ["p"]);
    assert.deepEqual(cells.get(cellKey("p", "2026-12-22"))?.map((each) => each.order_number), ["1002", "1001"]);
    assert.deepEqual(cells.get(cellKey(null, "2026-12-23"))?.map((each) => each.order_number), ["1003"]);
    assert.deepEqual(others, ["gone"]);
    assert.equal([...cells.values()].flat().length, 4);
    assert.equal(dayLoad(jobs, "2026-12-22"), 2);
  });

  it("lists what is left to plan, late jobs first", () => {
    const list = toPlan([
      job({ order_number: "1", priority: "urgent" }),
      job({ order_number: "2", planned_date: "2026-12-18" }),
      job({ order_number: "3", planned_date: "2026-12-22" }),
      job({ order_number: "4", status: "completed" }),
    ], "2026-12-21");
    assert.deepEqual(list.map((each) => [each.job.order_number, each.late]), [["2", true], ["1", false]]);
    // A late job in the week shown is seen there, not in the list.
    assert.deepEqual(toPlan([job({ order_number: "2", planned_date: "2026-12-18" })], "2026-12-21", "2026-12-14"), []);
  });

  it("opens on next week at the weekend", () => {
    assert.equal(startWeek("2026-12-18"), "2026-12-14");
    assert.equal(startWeek("2026-12-20"), "2026-12-21");
  });

  it("says what was mailed", () => {
    assert.equal(
      daySheetsText("2026-12-22", [{ name: "Patrik", jobs: 2 }, { name: "Sara", jobs: 1 }], 1, "log"),
      "Arbetsordrarna för tis 22/12 är skickade till Patrik (2) och Sara (1). 1 jobb saknar tekniker och skickades inte. Testläge: mejlen skrevs bara till serverns logg.",
    );
    assert.equal(daySheetsText("2026-12-22", [], 0, "smtp"), "Ingen tekniker har jobb tis 22/12.");
  });
});
