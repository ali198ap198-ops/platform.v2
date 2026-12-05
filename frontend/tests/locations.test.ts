// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  balanceAt,
  defaultLocation,
  flaggedAt,
  flaggedLocations,
  locationCodeProblem,
  locationForPart,
  locationForTaking,
  locationLabel,
  parentChoices,
  treeRows,
  vehicleOf,
} from "../src/workshop/locations.ts";
import type { LocationKind, StockLocation } from "../src/workshop/types.ts";

function location(
  id: string,
  kind: LocationKind,
  code: string,
  extra: Partial<StockLocation> = {},
): StockLocation {
  return {
    id,
    kind,
    code,
    name: extra.name ?? code,
    path: extra.path ?? code,
    parent_id: null,
    technician_id: null,
    is_default: false,
    created_at: "2026-12-05T10:00:00+00:00",
    archived_at: null,
    ...extra,
  };
}

const main = location("main", "warehouse", "HUVUDLAGER", { name: "Huvudlager", is_default: true });
const branch = location("branch", "warehouse", "FILIAL", { name: "Filialen" });
const zoneB = location("zb", "zone", "B", { name: "Zon B", parent_id: "main" });
const zoneA = location("za", "zone", "A", { name: "Zon A", parent_id: "main" });
const shelf14 = location("s14", "shelf", "14B", { name: "Hylla 14B", parent_id: "za" });
const shelf2 = location("s2", "shelf", "2A", { name: "Hylla 2A", parent_id: "za" });
const bin = location("b1", "bin", "14B-3", { name: "Fack 3", parent_id: "s14" });
const loose = location("s9", "shelf", "9", { name: "Hylla 9", parent_id: "main" });
const van = location("van", "vehicle", "BIL-1", { name: "Servicebil Patrik", technician_id: "patrik" });
const oldVan = location("old", "vehicle", "BIL-0", {
  technician_id: "sara",
  archived_at: "2026-12-01T10:00:00+00:00",
});
const all = [van, bin, shelf2, zoneB, branch, loose, shelf14, zoneA, main, oldVan];

const balances = [
  { location_id: "s14", location_code: "14B", quantity: 4, needs_count: false },
  { location_id: "van", location_code: "BIL-1", quantity: -2, needs_count: true },
];

describe("treeRows", () => {
  it("lists each warehouse with what is in it, the default first and vans last", () => {
    assert.deepEqual(
      treeRows(all).map((row) => `${"-".repeat(row.depth)}${row.location.code}`),
      ["HUVUDLAGER", "-A", "--2A", "--14B", "---14B-3", "-B", "-9", "FILIAL", "BIL-0", "BIL-1"],
    );
  });

  it("shows a location whose parent is not listed at the top level", () => {
    assert.deepEqual(
      treeRows([bin, van]).map((row) => [row.location.code, row.depth]),
      [["14B-3", 0], ["BIL-1", 0]],
    );
  });
});

describe("parentChoices", () => {
  it("offers only active locations of the kinds the backend allows", () => {
    assert.deepEqual(parentChoices(all, "zone").map((item) => item.code), ["HUVUDLAGER", "FILIAL"]);
    assert.deepEqual(parentChoices(all, "shelf").map((item) => item.code), ["HUVUDLAGER", "A", "B", "FILIAL"]);
    assert.deepEqual(parentChoices(all, "bin").map((item) => item.code), ["2A", "14B", "9"]);
    assert.deepEqual(parentChoices(all, "vehicle"), []);
    assert.deepEqual(parentChoices(all, "warehouse"), []);
  });
});

describe("where stock moves by default", () => {
  it("finds the default and the user's active van", () => {
    assert.equal(defaultLocation(all)?.id, "main");
    assert.equal(vehicleOf(all, "patrik")?.id, "van");
    assert.equal(vehicleOf(all, "sara"), undefined);
  });

  it("takes from the van, else the part's location, else the default", () => {
    assert.equal(locationForTaking(all, { default_location_id: "s14" }, "patrik")?.id, "van");
    assert.equal(locationForTaking(all, { default_location_id: "s14" }, "lager")?.id, "s14");
    assert.equal(locationForTaking(all, { default_location_id: null }, "lager")?.id, "main");
  });

  it("receives and counts at the part's location, or the default when it is archived", () => {
    assert.equal(locationForPart(all, { default_location_id: "s14" })?.id, "s14");
    assert.equal(locationForPart(all, { default_location_id: "old" })?.id, "main");
    assert.equal(locationForPart(all, {})?.id, "main");
  });
});

describe("balances", () => {
  it("reads the stock and the flag at a location", () => {
    const part = { stock_balances: balances };
    assert.equal(balanceAt(part, "s14"), 4);
    assert.equal(balanceAt(part, "van"), -2);
    assert.equal(balanceAt(part, "s2"), 0);
    assert.equal(balanceAt({}, "s14"), 0);
    assert.equal(flaggedAt(part, "van"), true);
    assert.equal(flaggedAt(part, "s14"), false);
  });

  it("lists flagged locations with their parts in tree order", () => {
    const parts = [
      { id: "p1", stock_balances: balances },
      { id: "p2", stock_balances: [{ location_id: "s14", location_code: "14B", quantity: 0, needs_count: true }] },
    ];
    assert.deepEqual(
      flaggedLocations(all, parts).map((item) => [item.location.code, item.partIds]),
      [["14B", ["p2"]], ["BIL-1", ["p1"]]],
    );
  });
});

describe("labels and codes", () => {
  it("shows the code with the name unless the name repeats it", () => {
    assert.equal(locationLabel(shelf14), "14B – Hylla 14B");
    assert.equal(locationLabel(location("x", "shelf", "7")), "7");
  });

  it("explains a code the backend would refuse", () => {
    assert.equal(locationCodeProblem("14B"), "");
    assert.equal(locationCodeProblem("BIL 3"), "");
    assert.match(locationCodeProblem("  "), /Ange en kod/);
    assert.match(locationCodeProblem("X".repeat(31)), /högst 30/);
    assert.match(locationCodeProblem("A\tB"), /osynliga/);
    assert.match(locationCodeProblem("A​B"), /osynliga/);
    assert.match(locationCodeProblem("A B"), /osynliga/);
  });
});
