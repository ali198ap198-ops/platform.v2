// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fullyReceived, groupSuggestions, orderMailto, orderText, remaining } from "../src/warehouse/purchasing.ts";
import { EMPTY_DRAFT, draftFromPart, draftProblems, partUpdate } from "../src/warehouse/partForm.ts";
import type { Part, PurchaseOrder, PurchaseSuggestion, Supplier } from "../src/shared/types.ts";

function suggestion(overrides: Partial<PurchaseSuggestion>): PurchaseSuggestion {
  return {
    part_id: "p1",
    article_number: "F-1",
    name: "Filter",
    unit: "st",
    stock: 1,
    on_order: 0,
    min_level: 4,
    max_level: 10,
    suggested_quantity: 9,
    supplier_id: null,
    supplier_name: null,
    supplier_article_number: null,
    purchase_price: null,
    lead_time_days: null,
    ...overrides,
  };
}

const supplier: Supplier = {
  id: "s1",
  name: "Delgrossisten AB",
  customer_number: "K-77",
  email: "order@delgrossisten.example",
  phone: null,
  notes: null,
  archived_at: null,
  created_at: "2026-12-11T08:00:00Z",
};

function order(lines: PurchaseOrder["lines"]): PurchaseOrder {
  return {
    id: "o1",
    number: 1004,
    supplier_id: "s1",
    status: "ordered",
    note: null,
    expected_date: "2026-12-18",
    created_by: "u1",
    created_at: "2026-12-11T08:00:00Z",
    ordered_at: "2026-12-11T08:05:00Z",
    ordered_by: "u1",
    closed_at: null,
    closed_by: null,
    lines,
  };
}

describe("purchase suggestions", () => {
  it("groups per supplier by name, parts without a supplier last", () => {
    const groups = groupSuggestions([
      suggestion({ part_id: "a" }),
      suggestion({ part_id: "b", supplier_id: "s2", supplier_name: "Öbergs" }),
      suggestion({ part_id: "c", supplier_id: "s1", supplier_name: "Delgrossisten AB" }),
      suggestion({ part_id: "d", supplier_id: "s1", supplier_name: "Delgrossisten AB" }),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.supplierName, group.suggestions.map((item) => item.part_id)]),
      [
        ["Delgrossisten AB", ["c", "d"]],
        ["Öbergs", ["b"]],
        [null, ["a"]],
      ],
    );
  });
});

describe("purchase orders", () => {
  const parts = new Map<string, Part>([
    ["p1", { id: "p1", article_number: "F-1", name: "Oljefilter", unit: "st", supplier_article_number: "DG-551" } as Part],
    ["p2", { id: "p2", article_number: "OL-5", name: "Motorolja", unit: "l" } as Part],
  ]);

  it("knows what is still to come", () => {
    assert.equal(remaining({ quantity: 10, received_quantity: 4 }), 6);
    assert.equal(remaining({ quantity: 10, received_quantity: 12 }), 0);
    assert.equal(remaining({ quantity: 2.5, received_quantity: 0.3 }), 2.2);
    assert.equal(fullyReceived(order([{ id: "l1", part_id: "p1", quantity: 2, received_quantity: 2, unit_price: null }])), true);
    assert.equal(fullyReceived(order([{ id: "l1", part_id: "p1", quantity: 2, received_quantity: 1, unit_price: null }])), false);
  });

  it("writes the order with the supplier's numbers", () => {
    const text = orderText(
      order([
        { id: "l1", part_id: "p1", quantity: 6, received_quantity: 0, unit_price: null },
        { id: "l2", part_id: "p2", quantity: 20, received_quantity: 0, unit_price: null },
      ]),
      supplier,
      parts,
    );
    assert.match(text, /^Beställning 1004/);
    assert.match(text, /Kundnummer: K-77/);
    assert.match(text, /6 st {2}DG-551 {2}Oljefilter \(vårt nr F-1\)/);
    assert.match(text, /20 l {2}OL-5 {2}Motorolja/);
    assert.match(text, /Önskat leveransdatum: 2026-12-18/);
  });

  it("makes a mail link only with an address", () => {
    const sent = order([{ id: "l1", part_id: "p1", quantity: 1, received_quantity: 0, unit_price: null }]);
    assert.match(orderMailto(sent, supplier, parts) ?? "", /^mailto:order%40delgrossisten\.example\?subject=Best%C3%A4llning%201004&body=/);
    assert.equal(orderMailto(sent, { ...supplier, email: null }, parts), null);
    assert.equal(orderMailto(sent, undefined, parts), null);
  });
});

describe("purchasing fields on the part form", () => {
  const part = {
    id: "p1",
    article_number: "F-1",
    name: "Filter",
    description: null,
    unit: "st",
    whole_units: true,
    unit_price: "100.00",
    purchase_price: null,
    min_level: 4,
    max_level: null,
    supplier_id: null,
    supplier_article_number: null,
    lead_time_days: null,
    default_location_id: null,
    tracking: "none",
  } as unknown as Part;

  it("sends only the purchasing fields that changed", () => {
    assert.deepEqual(
      partUpdate(part, { ...draftFromPart(part), maxLevel: "12", supplierId: "s1", supplierArticleNumber: " DG-551 ", leadTimeDays: "5" }),
      { max_level: 12, supplier_id: "s1", supplier_article_number: "DG-551", lead_time_days: 5 },
    );
    const set = { ...part, max_level: 12, supplier_id: "s1", lead_time_days: 5 } as Part;
    assert.deepEqual(partUpdate(set, { ...draftFromPart(set), maxLevel: "", supplierId: "", leadTimeDays: "" }), {
      max_level: null,
      supplier_id: null,
      lead_time_days: null,
    });
  });

  it("checks the maximum and the delivery time", () => {
    assert.deepEqual(draftProblems({ ...EMPTY_DRAFT, name: "x", minLevel: "4", maxLevel: "2" }), [
      "Maxnivån kan inte vara lägre än miniminivån.",
    ]);
    assert.deepEqual(draftProblems({ ...EMPTY_DRAFT, name: "x", maxLevel: "2" }), ["Ange en miniminivå för att använda maxnivå."]);
    assert.deepEqual(draftProblems({ ...EMPTY_DRAFT, name: "x", leadTimeDays: "400" }), [
      "Leveranstiden ska vara ett antal dagar (0–365), eller tom.",
    ]);
    assert.deepEqual(draftProblems({ ...EMPTY_DRAFT, name: "x", minLevel: "4", maxLevel: "8", leadTimeDays: "7" }), []);
  });
});
