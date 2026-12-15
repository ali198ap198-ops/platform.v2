// Run with: npm test. The 10-second withdrawal (src/warehouse/quickWithdrawal.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PURPOSES, QUICK_STEPS, addToQuantity, orderLabel, purposeLabel } from "../src/warehouse/quickWithdrawal.ts";

const litres = { unit: "l", whole_units: false };
const pieces = { unit: "st", whole_units: true };

describe("snabbuttag", () => {
  it("offers +1, +5, +10 and +20", () => {
    assert.deepEqual([...QUICK_STEPS], [1, 5, 10, 20]);
  });

  it("replaces the untouched preset on the first press, then adds", () => {
    assert.equal(addToQuantity("1", 5, pieces, true), "5");
    assert.equal(addToQuantity("5", 10, pieces), "15");
  });

  it("adds to a decimal comma quantity and writes a comma back", () => {
    assert.equal(addToQuantity("2,5", 1, litres), "3,5");
    assert.equal(addToQuantity("0,25", 5, litres), "5,25");
  });

  it("starts from 0 when the field holds no number", () => {
    assert.equal(addToQuantity("abc", 1, pieces), "1");
  });

  it("names the recipients in plain Swedish", () => {
    assert.deepEqual(PURPOSES.map(purposeLabel), ["Arbetsorder", "Garanti/reklamation", "Intern verkstad"]);
    assert.equal(orderLabel("INTERN"), "Intern verkstad");
    assert.equal(orderLabel("GARANTI"), "Garanti/reklamation");
    assert.equal(orderLabel("1004"), "1004");
  });
});
