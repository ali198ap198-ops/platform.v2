// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_QUANTITY,
  formatNumber,
  formatQuantity,
  formatSigned,
  parseQuantity,
  quantityProblem,
  quantityStep,
  roundQuantity,
} from "../src/shared/quantities.ts";
import { barcodeProblem, gtinCheckDigit, guessSymbology } from "../src/warehouse/barcodes.ts";
import {
  EMPTY_DRAFT,
  draftFromPart,
  draftProblems,
  parsePrice,
  partCreate,
  partUpdate,
} from "../src/warehouse/partForm.ts";
import { buildPartSearchIndex, partForEnter, searchParts } from "../src/warehouse/partSearch.ts";
import { findParts, partForCode } from "../src/shared/jobLogic.ts";
import type { Part } from "../src/shared/types.ts";
import type { StockPart } from "../src/shared/jobTypes.ts";

const pieces = { unit: "st", whole_units: true };
const litres = { unit: "l", whole_units: false };

function part(overrides: Partial<Part> = {}): Part {
  return {
    id: "p1",
    article_number: "40-0599",
    name: "Motorolja lös",
    description: null,
    stock_quantity: 182.5,
    created_at: "2026-12-05T10:00:00+00:00",
    unit: "l",
    whole_units: false,
    unit_price: "79.00",
    purchase_price: "41.00",
    min_level: 50,
    below_minimum: false,
    default_location_id: "loc-2b",
    location: "2B",
    needs_count: false,
    stock_balances: [{ location_id: "loc-2b", location_code: "2B", quantity: 182.5, needs_count: false }],
    has_image: false,
    image_file: null,
    barcodes: [],
    aliases: [],
    retired_numbers: [],
    ...overrides,
  };
}

describe("parseQuantity", () => {
  it("takes whole numbers for whole-unit parts", () => {
    assert.equal(parseQuantity("3", pieces), 3);
    assert.equal(parseQuantity("3,0", pieces), 3);
    assert.equal(parseQuantity("2.5", pieces), null);
  });

  it("takes up to three decimals, with comma or point, for other parts", () => {
    assert.equal(parseQuantity("2,5", litres), 2.5);
    assert.equal(parseQuantity("0.125", litres), 0.125);
    assert.equal(parseQuantity(" 1 200,5 ", litres), 1200.5);
    assert.equal(parseQuantity("0,0001", litres), null);
  });

  it("refuses zero unless allowed, and anything that is not a number", () => {
    assert.equal(parseQuantity("0", pieces), null);
    assert.equal(parseQuantity("0", pieces, true), 0);
    for (const text of ["", "-1", "1e3", "abc", "1,2,3", "Infinity"]) {
      assert.equal(parseQuantity(text, litres), null, text);
    }
  });

  it("stays within the backend's numeric(12, 3)", () => {
    assert.equal(parseQuantity("999999999.999", litres), MAX_QUANTITY);
    assert.equal(parseQuantity("1000000000", litres), null);
  });

  it("treats an unknown part as whole pieces", () => {
    assert.equal(parseQuantity("1.5", null), null);
    assert.equal(quantityStep(null), "1");
    assert.equal(quantityStep(litres), "0.001");
  });
});

describe("quantityProblem", () => {
  it("explains what to type, in the part's unit", () => {
    assert.equal(quantityProblem("1,5", pieces), "Ange ett heltal större än 0 (st).");
    assert.equal(quantityProblem("1,2345", litres), "Ange ett tal större än 0 med högst tre decimaler (l).");
    assert.equal(quantityProblem("-1", pieces, true), "Ange ett heltal (st).");
    assert.equal(quantityProblem("", pieces), "");
    assert.equal(quantityProblem("2", pieces), "");
  });
});

describe("formatting quantities", () => {
  it("writes Swedish decimals with the unit", () => {
    assert.equal(formatQuantity(2.5, "l"), "2,5 l");
    assert.equal(formatQuantity(4), "4 st");
    assert.equal(formatNumber(-3), "-3");
    assert.equal(formatNumber(1200).replace(/\s/g, " "), "1 200");
  });

  it("rounds away floating point noise", () => {
    assert.equal(roundQuantity(0.1 + 0.2), 0.3);
    assert.equal(formatSigned(0.3 - 0.1), "+0,2");
    assert.equal(formatSigned(-0.5), "-0,5");
    assert.equal(formatSigned(0), "0");
  });
});

describe("barcodes", () => {
  it("computes GS1 check digits", () => {
    assert.equal(gtinCheckDigit("735001240599"), 1);
    assert.equal(gtinCheckDigit("400638133393"), 1);
    assert.equal(gtinCheckDigit("9638507"), 4);
  });

  it("checks retail codes like the backend", () => {
    assert.equal(barcodeProblem("ean13", "7350012405991"), "");
    assert.match(barcodeProblem("ean13", "7350012405990"), /Kontrollsiffran/);
    assert.match(barcodeProblem("ean13", "735001240599"), /exakt 13 siffror/);
    assert.equal(barcodeProblem("ean8", "96385074"), "");
    assert.equal(barcodeProblem("upca", "036000291452"), "");
    assert.match(barcodeProblem("code39", "abc"), /Code 39/);
    assert.equal(barcodeProblem("code128", "Ab-1/x"), "");
    assert.equal(barcodeProblem("qr", " "), "Ange koden.");
  });

  it("guesses the symbology from the code", () => {
    assert.equal(guessSymbology("7350012405991"), "ean13");
    assert.equal(guessSymbology("96385074"), "ean8");
    assert.equal(guessSymbology("036000291452"), "upca");
    // A wrong check digit keeps the type, so the form reports it.
    assert.equal(guessSymbology("7350012405990"), "ean13");
    assert.equal(guessSymbology("ABC-123"), "code128");
    assert.equal(guessSymbology("ÅÄÖ"), "other");
  });
});

describe("the part form", () => {
  it("parses prices with comma or point to two decimals", () => {
    assert.equal(parsePrice("79,5"), "79.50");
    assert.equal(parsePrice(" 1 450 "), "1450.00");
    assert.equal(parsePrice(""), null);
    assert.equal(parsePrice("1,234"), undefined);
    assert.equal(parsePrice("-5"), undefined);
    assert.equal(parsePrice("100000000"), undefined);
  });

  it("builds a create request in the backend's shape", () => {
    const draft = { ...EMPTY_DRAFT, name: " Olja ", unit: "l", decimals: true, unitPrice: "79", minLevel: "50" };
    assert.deepEqual(partCreate(draft, " 40-0599 ", "182,5"), {
      article_number: "40-0599",
      name: "Olja",
      description: null,
      initial_stock: 182.5,
      unit: "l",
      whole_units: false,
      unit_price: "79.00",
      purchase_price: null,
      min_level: 50,
      max_level: null,
      supplier_id: null,
      supplier_article_number: null,
      lead_time_days: null,
      default_location_id: null,
      tracking: "none",
      tracks_best_before: false,
    });
    assert.equal(partCreate({ ...draft, locationId: "loc-14b" }, "40-0599", "1")?.default_location_id, "loc-14b");
  });

  it("creates a part with batch or serial numbers without stock", () => {
    const draft = { ...EMPTY_DRAFT, name: "Bromsvätska", tracking: "batch" as const, bestBefore: true };
    const request = partCreate(draft, "20-1001", "0");
    assert.equal(request?.tracking, "batch");
    assert.equal(request?.tracks_best_before, true);
    assert.equal(partCreate(draft, "20-1001", "5"), null);
    // Best-before dates only with lots.
    assert.equal(partCreate({ ...draft, tracking: "none" }, "20-1001", "0")?.tracks_best_before, false);
    // Serial numbers are whole units.
    const serial = { ...draft, tracking: "serial" as const, decimals: true };
    assert.equal(partCreate(serial, "60-3100", "0"), null);
    assert.ok(draftProblems(serial).includes("En artikel med serienummer räknas i hela enheter."));
  });

  it("refuses decimals for parts counted in whole units", () => {
    const draft = { ...EMPTY_DRAFT, name: "Filter" };
    assert.equal(partCreate(draft, "F-1", "1,5"), null);
    assert.equal(partCreate({ ...draft, minLevel: "0,5" }, "F-1", "1"), null);
    assert.ok(partCreate(draft, "F-1", ""));
  });

  it("lists every problem in Swedish", () => {
    const problems = draftProblems({ ...EMPTY_DRAFT, unit: "", unitPrice: "x", purchasePrice: "y", minLevel: "z" });
    assert.equal(problems.length, 5);
  });

  it("sends only the fields that changed", () => {
    const current = part();
    assert.equal(partUpdate(current, draftFromPart(current)), null);
    assert.deepEqual(
      partUpdate(current, { ...draftFromPart(current), purchasePrice: "", minLevel: "40", unitPrice: "79,00" }),
      { purchase_price: null, min_level: 40 },
    );
    assert.deepEqual(
      partUpdate(part({ stock_quantity: 3, min_level: null }), {
        ...draftFromPart(part({ stock_quantity: 3, min_level: null })),
        decimals: false,
        unit: "st",
      }),
      { unit: "st", whole_units: true },
    );
    assert.deepEqual(partUpdate(current, { ...draftFromPart(current), locationId: "loc-3a" }), {
      default_location_id: "loc-3a",
    });
    assert.deepEqual(partUpdate(current, { ...draftFromPart(current), locationId: "" }), {
      default_location_id: null,
    });
  });

  it("changes best-before dates only for a part with lots", () => {
    const untracked = part();
    assert.equal(partUpdate(untracked, { ...draftFromPart(untracked), bestBefore: true }), null);
    const batch = part({ tracking: "batch", tracks_best_before: false });
    assert.deepEqual(partUpdate(batch, { ...draftFromPart(batch), bestBefore: true }), { tracks_best_before: true });
    // The tracking itself is changed on its own (POST /parts/{id}/tracking).
    assert.equal(partUpdate(batch, { ...draftFromPart(batch), tracking: "serial" }), null);
  });
});

describe("barcodes in the stock search", () => {
  const withCodes = part({
    barcodes: [
      { id: "b1", part_id: "p1", code: "7350012405991", symbology: "ean13", package: null, factor: 1, created_by: null, created_at: "" },
    ],
  });
  const other = part({ id: "p2", article_number: "7350", name: "Annan" });
  const index = buildPartSearchIndex([withCodes, other]);

  it("finds a part by its whole barcode and lets Enter pick it", () => {
    const result = searchParts(index, "7350012405991", 10);
    assert.equal(result.matches[0]?.part.id, "p1");
    assert.equal(result.matches[0]?.via, "barcode");
    assert.equal(partForEnter(result)?.part.id, "p1");
  });

  it("does not match part of a barcode", () => {
    const result = searchParts(index, "73500124", 10);
    assert.deepEqual(result.matches.map((m) => m.part.id), []);
  });
});

describe("partForCode", () => {
  const screws: StockPart = {
    id: "s",
    article_number: "90-0825",
    name: "Skruv M8x25",
    stock_quantity: 200,
    unit: "st",
    whole_units: true,
    aliases: ["SKRUV-8"],
    barcodes: [
      { code: "7350012908256", package: null, factor: 1 },
      { code: "7350012908997", package: "ask", factor: 100 },
    ],
  };

  it("gives a package's number of units", () => {
    assert.deepEqual(partForCode([screws], "7350012908997"), { part: screws, quantity: 100, package: "ask" });
  });

  it("gives one unit for a single-unit barcode, the article number or an alias", () => {
    for (const code of ["7350012908256", "90-0825", " skruv-8 "]) {
      assert.deepEqual(partForCode([screws], code), { part: screws, quantity: 1, package: null }, code);
    }
  });

  it("finds nothing for other codes, and search falls back to names", () => {
    assert.equal(partForCode([screws], "7350012908"), null);
    assert.deepEqual(findParts([screws], "7350012908997"), [screws]);
    assert.deepEqual(findParts([screws], "m8x"), [screws]);
  });
});
