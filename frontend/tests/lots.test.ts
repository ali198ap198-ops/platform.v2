// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gs1Date, gs1Year, gtinCandidates, parseGs1, partForGs1 } from "../src/workshop/gs1.ts";
import {
  EMPTY_LOT_DRAFT,
  addDays,
  bestBeforeText,
  duplicateNumber,
  expiryState,
  fefoPick,
  formatLots,
  lotDraftFromGs1,
  lotRequest,
  lotsAt,
  lotsToReturn,
  parseNumbers,
  todayIso,
  trackingForm,
  trackingRequest,
} from "../src/workshop/lots.ts";
import type { PartBalance, StockLot } from "../src/workshop/types.ts";

const TODAY = "2026-12-05";

function lot(id: string, number: string, bestBefore: string | null, at: Record<string, number>): StockLot {
  return {
    id,
    part_id: "p1",
    article_number: "20-1001",
    part_name: "Bromsvätska",
    number,
    best_before: bestBefore,
    created_at: "2026-01-01T00:00:00Z",
    quantity: Object.values(at).reduce((sum, value) => sum + value, 0),
    balances: Object.entries(at).map(([location_id, quantity]) => ({
      location_id,
      location_code: location_id.toUpperCase(),
      quantity,
    })),
  };
}

describe("dates", () => {
  it("gives today as an ISO date and adds days across months", () => {
    assert.equal(todayIso(new Date(2026, 0, 5)), "2026-01-05");
    assert.equal(addDays("2026-12-20", 30), "2027-01-19");
  });

  it("tells expired, soon and later apart", () => {
    assert.equal(expiryState("2026-12-04", TODAY), "expired");
    assert.equal(expiryState("2026-12-05", TODAY), "soon");
    assert.equal(expiryState("2027-01-04", TODAY), "soon");
    assert.equal(expiryState("2027-01-05", TODAY), "ok");
    assert.equal(expiryState(null, TODAY), "none");
    assert.equal(bestBeforeText("2026-11-30", TODAY), "utgånget 2026-11-30");
    assert.equal(bestBeforeText("2027-03-01", TODAY), "bäst före 2027-03-01");
  });
});

describe("first expired, first out", () => {
  const lots = [
    lot("a", "SOON", "2026-12-20", { van: 2, shelf: 5 }),
    lot("b", "OLD", "2026-11-30", { van: 4 }),
    lot("c", "LATE", "2027-06-01", { van: 3 }),
    lot("d", "NODATE", null, { van: 1 }),
  ];

  it("lists the lots at a location in the backend's order", () => {
    assert.deepEqual(
      lotsAt(lots, "van").map(({ lot: item, quantity }) => [item.number, quantity]),
      [["SOON", 2], ["OLD", 4], ["LATE", 3], ["NODATE", 1]],
    );
    assert.deepEqual(lotsAt(lots, "elsewhere"), []);
  });

  it("skips expired lots and takes the rest from the last one picked", () => {
    const here = lotsAt(lots, "van");
    assert.deepEqual(fefoPick(here, 4, TODAY), [
      { number: "SOON", quantity: 2 },
      { number: "LATE", quantity: 2 },
    ]);
    assert.deepEqual(fefoPick(here, 8, TODAY), [
      { number: "SOON", quantity: 2 },
      { number: "LATE", quantity: 3 },
      { number: "NODATE", quantity: 3 },
    ]);
  });

  it("picks nothing when only expired lots are there", () => {
    assert.equal(fefoPick(lotsAt(lots.slice(1, 2), "van"), 1, TODAY), null);
  });
});

describe("numbers", () => {
  it("reads one number per line, comma or semicolon", () => {
    assert.deepEqual(parseNumbers(" SN-1\nSN-2 , SN-3;;\n"), ["SN-1", "SN-2", "SN-3"]);
  });

  it("finds a number given twice without regard to case", () => {
    assert.equal(duplicateNumber(["SN-1", "sn-2", "SN-2"]), "SN-2");
    assert.equal(duplicateNumber(["SN-1", "SN-2"]), null);
  });

  it("formats lots, serial numbers without a count", () => {
    assert.equal(formatLots([{ number: "A", quantity: 2.5 }, { number: "B", quantity: 1 }]), "A × 2,5, B × 1");
    assert.equal(formatLots([{ number: "SN-1", quantity: 1 }], "serial"), "SN-1");
  });

  it("returns from the latest lots on the order first", () => {
    const onOrder = [
      { lot_id: "1", number: "A", best_before: null, quantity: 2 },
      { lot_id: "2", number: "B", best_before: null, quantity: 1 },
    ];
    assert.deepEqual(lotsToReturn(onOrder, 1), [{ number: "B", quantity: 1 }]);
    assert.deepEqual(lotsToReturn(onOrder, 2), [
      { number: "B", quantity: 1 },
      { number: "A", quantity: 1 },
    ]);
    assert.equal(lotsToReturn(onOrder, 4), null);
  });
});

describe("the lots a form names", () => {
  const known = [lot("k1", "DOT4-2611", "2027-01-14", { shelf: 4 }), lot("k2", "UNDATED", null, { shelf: 1 })];
  const batch = { tracking: "batch" as const, tracks_best_before: true };
  const serial = { tracking: "serial" as const, tracks_best_before: false };

  it("names nothing for an untracked part", () => {
    assert.deepEqual(lotRequest({ tracking: "none" }, "receive", EMPTY_LOT_DRAFT, 3, []), {
      lots: null,
      quantity: null,
      problem: null,
    });
  });

  it("needs a batch number and a date for a new batch received", () => {
    assert.equal(lotRequest(batch, "receive", EMPTY_LOT_DRAFT, 3, known).problem, "Ange batchnumret.");
    assert.equal(
      lotRequest(batch, "receive", { ...EMPTY_LOT_DRAFT, number: "NEW-1" }, 3, known).problem,
      "Ange bäst före-datum.",
    );
    assert.deepEqual(
      lotRequest(batch, "receive", { ...EMPTY_LOT_DRAFT, number: "NEW-1", bestBefore: "2027-05-01" }, 3, known).lots,
      [{ number: "NEW-1", quantity: 3, best_before: "2027-05-01" }],
    );
  });

  it("takes a known batch's date and refuses another", () => {
    assert.deepEqual(lotRequest(batch, "receive", { ...EMPTY_LOT_DRAFT, number: "dot4-2611" }, 2, known).lots, [
      { number: "dot4-2611", quantity: 2 },
    ]);
    assert.equal(
      lotRequest(batch, "receive", { ...EMPTY_LOT_DRAFT, number: "DOT4-2611", bestBefore: "2027-02-01" }, 2, known)
        .problem,
      "DOT4-2611 har redan bäst före 2027-01-14.",
    );
  });

  it("leaves batches to first expired first when taking, unless one is chosen", () => {
    assert.deepEqual(lotRequest(batch, "take", EMPTY_LOT_DRAFT, 2, known), { lots: null, quantity: null, problem: null });
    assert.deepEqual(lotRequest(batch, "take", { ...EMPTY_LOT_DRAFT, choice: "k2" }, 2, known).lots, [
      { number: "UNDATED", quantity: 2 },
    ]);
    assert.deepEqual(lotRequest(batch, "take", { ...EMPTY_LOT_DRAFT, choice: "other", number: "X-9" }, 1, known).lots, [
      { number: "X-9", quantity: 1 },
    ]);
  });

  it("counts serial numbers ticked and typed, once each", () => {
    const draft = { ...EMPTY_LOT_DRAFT, serials: ["SN-1"], serialText: "SN-2\nSN-3" };
    const request = lotRequest(serial, "take", draft, null, []);
    assert.equal(request.quantity, 3);
    assert.deepEqual(request.lots?.map((line) => line.number), ["SN-1", "SN-2", "SN-3"]);
    assert.equal(
      lotRequest(serial, "receive", { ...EMPTY_LOT_DRAFT, serialText: "SN-1\nsn-1" }, null, []).problem,
      "Serienumret sn-1 finns två gånger.",
    );
    assert.equal(lotRequest(serial, "take", EMPTY_LOT_DRAFT, null, []).problem, "Ange serienumret för varje enhet.");
  });

  it("needs no date for a known batch without one", () => {
    assert.equal(lotRequest(batch, "receive", { ...EMPTY_LOT_DRAFT, number: "undated" }, 1, known).problem, null);
    assert.equal(lotRequest(batch, "count", { ...EMPTY_LOT_DRAFT, choice: "k2" }, 1, known).problem, null);
    assert.equal(
      lotRequest({ ...serial, tracks_best_before: true }, "receive", { ...EMPTY_LOT_DRAFT, serialText: "SN-9" }, null, [])
        .problem,
      "Ange bäst före-datum.",
    );
  });

  it("names the counted lot", () => {
    assert.equal(lotRequest(batch, "count", EMPTY_LOT_DRAFT, 2, known).problem, "Ange batchnumret.");
    assert.deepEqual(lotRequest(batch, "count", { ...EMPTY_LOT_DRAFT, choice: "k1" }, 2, known).lots, [
      { number: "DOT4-2611", quantity: 2, best_before: null },
    ]);
  });
});

describe("GS1 barcodes", () => {
  it("reads GTIN, batch, best-before and serial with separators", () => {
    const scanned = "]C10107350012010010172701141" + "0DOT4-2611\u001d21SN 7";
    assert.deepEqual(parseGs1(scanned, 2026), {
      gtin: "07350012010010",
      batch: "DOT4-2611",
      serial: "SN 7",
      bestBefore: "2027-01-14",
      count: null,
    });
  });

  it("reads the human-readable form", () => {
    assert.deepEqual(parseGs1("(01)07350012010010(15)270200(10)B-1(30)12", 2026), {
      gtin: "07350012010010",
      batch: "B-1",
      serial: null,
      bestBefore: "2027-02-28",
      count: 12,
    });
  });

  it("leaves plain codes alone", () => {
    assert.equal(parseGs1("7350012010010", 2026), null);
    assert.equal(parseGs1("20-1001", 2026), null);
    assert.equal(parseGs1("0112345678901234", 2026), null);
  });

  it("refuses a broken element string", () => {
    assert.equal(parseGs1("(01)0735(10)B", 2026), null);
    assert.equal(parseGs1("]d201073500120100101" + "0" + "X".repeat(21), 2026), null);
  });

  it("follows the GS1 century rule and the last day of the month", () => {
    assert.equal(gs1Year(27, 2026), 2027);
    assert.equal(gs1Year(80, 2026), 1980);
    assert.equal(gs1Year(10, 2070), 2110);
    assert.equal(gs1Date("240200", 2026), "2024-02-29");
    assert.equal(gs1Date("271301", 2026), null);
  });

  it("matches a GTIN-14 to the EAN-13 or UPC-A stored on a part", () => {
    assert.deepEqual(gtinCandidates("07350012010010"), ["07350012010010", "7350012010010"]);
    assert.deepEqual(gtinCandidates("00012345678905"), ["00012345678905", "0012345678905", "012345678905"]);
  });
});

describe("a helper for the expiry list", () => {
  it("adds 30 days for the overview", () => {
    assert.equal(addDays(TODAY, 30), "2027-01-04");
  });
});

describe("changing how a part is traced", () => {
  const balance = (location_id: string, quantity: number, needs_count = false): PartBalance => ({
    location_id,
    location_code: location_id.toUpperCase(),
    quantity,
    needs_count,
  });
  const part = (balances: PartBalance[], extra = {}) => ({
    tracking: "none" as const,
    tracks_best_before: false,
    unit: "st",
    whole_units: true,
    stock_quantity: balances.reduce((sum, item) => sum + item.quantity, 0),
    stock_balances: balances,
    ...extra,
  });

  it("starts with one batch per location with stock", () => {
    const form = trackingForm(part([balance("a", 4), balance("b", 0)]), "batch");
    assert.deepEqual(form.rows, [{ locationId: "a", number: "", quantity: "4", bestBefore: "" }]);
  });

  it("puts the stock into batches that add up per location", () => {
    const current = part([balance("a", 4), balance("b", 2)]);
    const form = trackingForm(current, "batch");
    form.rows = [
      { locationId: "a", number: "B1", quantity: "3", bestBefore: "" },
      { locationId: "a", number: "B2", quantity: "1", bestBefore: "" },
      { locationId: "b", number: "B1", quantity: "2", bestBefore: "" },
    ];
    const { request, problem } = trackingRequest(current, form, 0);
    assert.equal(problem, null);
    assert.equal(request?.lots.length, 3);
    form.rows[1] = { locationId: "a", number: "B2", quantity: "2", bestBefore: "" };
    assert.match(trackingRequest(current, form, 0).problem ?? "", /^Batcherna på A ska tillsammans bli saldot där, 4 st/);
    form.bestBefore = true;
    form.rows[1] = { locationId: "a", number: "B2", quantity: "1", bestBefore: "" };
    assert.equal(trackingRequest(current, form, 0).problem, "Ange bäst före-datum för B1.");
  });

  it("needs one serial number per unit", () => {
    const current = part([balance("a", 2)]);
    const form = { ...trackingForm(current, "serial"), serials: { a: "S1" } };
    assert.match(trackingRequest(current, form, 0).problem ?? "", /^Ange 2 serienummer på A/);
    form.serials = { a: "S1\ns1" };
    assert.equal(trackingRequest(current, form, 0).problem, "Serienumret s1 finns två gånger.");
    form.serials = { a: "S1\nS2" };
    assert.deepEqual(trackingRequest(current, form, 0).request?.lots, [
      { location_id: "a", number: "S1", quantity: 1, best_before: null },
      { location_id: "a", number: "S2", quantity: 1, best_before: null },
    ]);
    const litres = part([balance("a", 2)], { whole_units: false });
    assert.match(trackingRequest(litres, form, 0).problem ?? "", /hela enheter/);
  });

  it("asks for a count first, and swaps batch and serial numbers only without lot stock", () => {
    const flagged = part([balance("a", 2, true)]);
    assert.match(trackingRequest(flagged, trackingForm(flagged, "batch"), 0).problem ?? "", /^Räkna artikeln först/);
    const batch = part([balance("a", 2)], { tracking: "batch" });
    assert.match(trackingRequest(batch, trackingForm(batch, "serial"), 2).problem ?? "", /kan bara bytas/);
    assert.deepEqual(trackingRequest(batch, trackingForm(batch, "serial"), 0).request, {
      tracking: "serial",
      tracks_best_before: false,
      lots: [],
    });
    assert.deepEqual(trackingRequest(batch, trackingForm(batch, "none"), 2).request, {
      tracking: "none",
      tracks_best_before: false,
      lots: [],
    });
  });
});

describe("a scanned GS1 code", () => {
  const scanned = parseGs1("(01)07350012631000(17)270114(10)DOT4-2611", 2026)!;

  it("finds the part by the GTIN in any of its forms", () => {
    const parts = [
      { id: "a", barcodes: [{ code: "7350012010010", factor: 1 }] },
      { id: "b", barcodes: [{ code: "7350012631000", factor: 6 }] },
    ];
    assert.deepEqual(partForGs1(parts, scanned), { part: parts[1], quantity: 6 });
    assert.equal(partForGs1(parts.slice(0, 1), scanned), null);
  });

  it("fills in the batch and its date", () => {
    assert.deepEqual(lotDraftFromGs1(scanned, "batch", "receive"), {
      ...EMPTY_LOT_DRAFT,
      choice: "other",
      number: "DOT4-2611",
      bestBefore: "2027-01-14",
    });
    assert.equal(lotDraftFromGs1(scanned, "batch", "take").bestBefore, "");
    assert.deepEqual(lotDraftFromGs1(scanned, "none", "receive"), EMPTY_LOT_DRAFT);
    const serial = parseGs1("(01)07350012631000(21)HP-58213", 2026)!;
    assert.equal(lotDraftFromGs1(serial, "serial", "take").serialText, "HP-58213");
  });
});
