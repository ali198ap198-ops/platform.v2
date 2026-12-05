// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canApproveReconciliation,
  isStaleReconciliation,
  reviewConfirmationText,
  STALE_APPROVAL_HINT,
} from "../src/workshop/reviewConfirmation.ts";

const pending = { status: "pending" as const, expected_quantity: 10, actual_quantity: 7 };
const part = { article_number: "A-1", stock_quantity: 10 };

describe("isStaleReconciliation", () => {
  it("is not stale while the stock still equals the expected quantity", () => {
    assert.equal(isStaleReconciliation(pending, part), false);
  });

  it("is stale when the stock has changed since the count", () => {
    assert.equal(isStaleReconciliation(pending, { stock_quantity: 8 }), true);
  });

  it("is never stale once reviewed", () => {
    const approved = { ...pending, status: "approved" as const };
    assert.equal(isStaleReconciliation(approved, { stock_quantity: 7 }), false);
  });

  it("is not stale when the part is unknown (the backend still decides)", () => {
    assert.equal(isStaleReconciliation(pending, undefined), false);
  });
});

describe("canApproveReconciliation", () => {
  it("allows approving a pending, up-to-date count", () => {
    assert.equal(canApproveReconciliation(pending, part), true);
  });

  it("blocks approving a stale count", () => {
    assert.equal(canApproveReconciliation(pending, { stock_quantity: 8 }), false);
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
