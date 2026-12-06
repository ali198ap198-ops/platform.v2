// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canApproveReconciliation,
  isStaleReconciliation,
  reviewConfirmationText,
  STALE_APPROVAL_HINT,
} from "../src/warehouse/reviewConfirmation.ts";

const pending = { status: "pending" as const, expected_quantity: 10, actual_quantity: 7, location_id: "van" };

// The part's stock per location; only the counted location matters.
function stock(van: number, shelf = 5) {
  return {
    article_number: "A-1",
    stock_balances: [
      { location_id: "van", location_code: "BIL-1", quantity: van, needs_count: false },
      { location_id: "shelf", location_code: "14B", quantity: shelf, needs_count: false },
    ],
  };
}

const part = stock(10);

describe("isStaleReconciliation", () => {
  it("is not stale while the stock still equals the expected quantity", () => {
    assert.equal(isStaleReconciliation(pending, part), false);
  });

  it("is stale when the stock at the counted location has changed since the count", () => {
    assert.equal(isStaleReconciliation(pending, stock(8)), true);
  });

  it("ignores changes at other locations", () => {
    assert.equal(isStaleReconciliation(pending, stock(10, 99)), false);
  });

  it("reads a location without a balance as zero", () => {
    const empty = { ...pending, expected_quantity: 0, location_id: "elsewhere" };
    assert.equal(isStaleReconciliation(empty, part), false);
  });

  it("is never stale once reviewed", () => {
    const approved = { ...pending, status: "approved" as const };
    assert.equal(isStaleReconciliation(approved, stock(7)), false);
  });

  it("is not stale when the part is unknown (the backend still decides)", () => {
    assert.equal(isStaleReconciliation(pending, undefined), false);
  });

  it("leaves a count of one batch to the backend", () => {
    assert.equal(isStaleReconciliation({ ...pending, lot_id: "lot-1" }, stock(8)), false);
  });
});

describe("a count of one batch or serial number", () => {
  it("names the lot in the confirmation", () => {
    const item = { ...pending, lot_number: "DOT4-2611" };
    assert.match(reviewConfirmationText(item, stock(10), "approved"), /^Godkänn avstämningen för A-1 batch DOT4-2611\?/);
    assert.match(
      reviewConfirmationText(item, { ...stock(10), tracking: "serial" as const }, "rejected"),
      /^Avslå avstämningen för A-1 serienummer DOT4-2611\?/,
    );
  });
});

describe("canApproveReconciliation", () => {
  it("allows approving a pending, up-to-date count", () => {
    assert.equal(canApproveReconciliation(pending, part), true);
  });

  it("blocks approving a stale count", () => {
    assert.equal(canApproveReconciliation(pending, stock(8)), false);
  });

  it("blocks approving a reconciliation that is already reviewed", () => {
    for (const status of ["approved", "rejected"] as const) {
      assert.equal(canApproveReconciliation({ ...pending, status }, part), false);
    }
  });

  it("explains how to proceed when approval is blocked", () => {
    assert.match(STALE_APPROVAL_HINT, /ny räkning/);
  });
});

describe("reviewConfirmationText", () => {
  it("states the new stock and the difference for an approval", () => {
    assert.equal(
      reviewConfirmationText(pending, part, "approved"),
      "Godkänn avstämningen för A-1? Lagersaldot ändras från 10 till 7 " +
        "(differens -3). Beslutet kan inte ångras.",
    );
  });

  it("names the counted location when given", () => {
    assert.match(
      reviewConfirmationText(pending, part, "approved", "Servicebil Patrik"),
      /^Godkänn avstämningen för A-1 på Servicebil Patrik\? /,
    );
  });

  it("shows a positive difference with a plus sign", () => {
    const text = reviewConfirmationText(
      { expected_quantity: 4, actual_quantity: 6 },
      part,
      "approved",
    );
    assert.match(text, /från 4 till 6 \(differens \+2\)/);
  });

  it("says that a rejection leaves the stock unchanged", () => {
    assert.equal(
      reviewConfirmationText(pending, part, "rejected"),
      "Avslå avstämningen för A-1? Lagret ändras inte. Beslutet kan inte ångras.",
    );
  });

  it("does not claim a stock figure when rejecting", () => {
    // The current stock may differ from expected_quantity for a stale count.
    const text = reviewConfirmationText(pending, part, "rejected");
    assert.doesNotMatch(text, /\b(10|7)\b/);
    assert.doesNotMatch(text, /Lagersaldot/);
  });

  it("falls back to a generic name when the part is unknown", () => {
    assert.match(reviewConfirmationText(pending, undefined, "approved"), /för artikeln\?/);
  });
});
