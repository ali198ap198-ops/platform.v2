// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { scrapRequest } from "../src/warehouse/scrap.ts";

describe("writing goods off", () => {
  it("counts what is left at the place, with the reason", () => {
    assert.deepEqual(scrapRequest("p", 5, 2, "Skadad", " tappad ", { location_id: "a1" }), {
      part_id: "p",
      actual_quantity: 3,
      notes: "Kasserat: Skadad – tappad",
      location_id: "a1",
      lot_number: null,
    });
    assert.equal(scrapRequest("p", 2.5, 0.3, "Utgånget datum", "", { location_id: "a1", lot_number: "L1" })?.actual_quantity, 2.2);
    assert.equal(scrapRequest("p", 2.5, 0.3, "Utgånget datum", "", { location_id: "a1", lot_number: "L1" })?.lot_number, "L1");
  });

  it("refuses more than there is, or nothing", () => {
    assert.equal(scrapRequest("p", 2, 3, "Skadad", "", { location_id: "a1" }), null);
    assert.equal(scrapRequest("p", 2, 0, "Skadad", "", { location_id: "a1" }), null);
    assert.equal(scrapRequest("p", 2, 2, "Skadad", "", { location_id: "a1" })?.actual_quantity, 0);
  });
});
