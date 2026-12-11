// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addToDraft, resolveScan } from "../src/warehouse/stockCounts.ts";

const places = [
  { id: "shelf-1a", code: "1A" },
  { id: "shelf-8d", code: "8D" },
];
const parts = [
  { id: "filter", article_number: "40-0610", aliases: ["OF-610"], barcodes: [{ code: "7350012406103", factor: 1 }, { code: "17350012406100", factor: 6 }] },
  { id: "oil", article_number: "40-0520", barcodes: [] },
  { id: "bulb", article_number: "90-0001", barcodes: [] },
  { id: "screw", article_number: "90-0825", barcodes: [] },
];
const lines = [
  { id: "l-filter", part_id: "filter", location_id: "shelf-8d", tracking: "none" as const },
  { id: "l-oil-1", part_id: "oil", location_id: "shelf-8d", tracking: "batch" as const },
  { id: "l-oil-2", part_id: "oil", location_id: "shelf-8d", tracking: "batch" as const },
  { id: "l-bulb", part_id: "bulb", location_id: "shelf-1a", tracking: "none" as const },
];

describe("scanning while counting", () => {
  it("moves to a shelf by its label", () => {
    assert.deepEqual(resolveScan(" 1a ", "shelf-8d", places, lines, parts), { kind: "place", locationId: "shelf-1a" });
  });

  it("counts a part's line here, a package as its units", () => {
    assert.deepEqual(resolveScan("7350012406103", "shelf-8d", places, lines, parts), { kind: "line", lineId: "l-filter", amount: 1 });
    assert.deepEqual(resolveScan("17350012406100", "shelf-8d", places, lines, parts), { kind: "line", lineId: "l-filter", amount: 6 });
    assert.deepEqual(resolveScan("of-610", "shelf-8d", places, lines, parts), { kind: "line", lineId: "l-filter", amount: 1 });
  });

  it("asks for the batch when a part has several lines here", () => {
    assert.deepEqual(resolveScan("40-0520", "shelf-8d", places, lines, parts), { kind: "lots", partId: "oil" });
  });

  it("tells where the count expects a part, or that it does not", () => {
    assert.deepEqual(resolveScan("90-0001", "shelf-8d", places, lines, parts), {
      kind: "elsewhere",
      partId: "bulb",
      locationIds: ["shelf-1a"],
    });
    assert.deepEqual(resolveScan("90-0825", "shelf-8d", places, lines, parts), { kind: "not-here", partId: "screw" });
    assert.deepEqual(resolveScan("nope", "shelf-8d", places, lines, parts), { kind: "unknown" });
    assert.deepEqual(resolveScan("  ", "shelf-8d", places, lines, parts), { kind: "unknown" });
  });

  it("adds scanned units to what is typed", () => {
    const line = { id: "l", counted: null, tracking: "none" as const, whole_units: true };
    const once = addToDraft({}, line, 1);
    assert.deepEqual(once, { l: "1" });
    assert.deepEqual(addToDraft(once, line, 6), { l: "7" });
    const serial = { id: "s", counted: 1, tracking: "serial" as const, whole_units: true };
    const none = {};
    assert.equal(addToDraft(none, serial, 1), none);
  });
});
