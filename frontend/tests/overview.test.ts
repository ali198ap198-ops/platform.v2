// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  latestWithdrawals,
  lowStockParts,
  openWorkOrders,
  pendingReconciliations,
  withdrawalCountByWorkOrder,
} from "../src/workshop/overview.ts";
import type {
  Part,
  PartWithdrawal,
  Reconciliation,
  WorkOrder,
} from "../src/workshop/types.ts";

function part(article_number: string, stock_quantity: number, min_level: number | null = null): Part {
  return {
    id: `id-${article_number}`,
    article_number,
    name: article_number,
    description: null,
    stock_quantity,
    min_level,
    below_minimum: min_level !== null && stock_quantity < min_level,
    unit: "st",
    created_at: "2026-11-30T10:00:00+00:00",
  } as Part;
}

function withdrawal(id: string, work_order_id: string, created_at: string): PartWithdrawal {
  return {
    id,
    part_id: "p",
    work_order_id,
    user_id: "u",
    quantity: 1,
    created_at,
  } as PartWithdrawal;
}

function reconciliation(id: string, status: Reconciliation["status"], created_at: string) {
  return {
    id,
    part_id: "p",
    expected_quantity: 2,
    actual_quantity: 1,
    status,
    notes: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at,
  } as Reconciliation;
}

describe("lowStockParts", () => {
  it("lists parts below their minimum level, not those at it", () => {
    const result = lowStockParts([part("A", 4, 5), part("B", 5, 5), part("C", 6, 5)]);
    assert.deepEqual(result.map((p) => p.article_number), ["A"]);
  });

  it("lists parts without a minimum only when they are out of stock", () => {
    const result = lowStockParts([part("A", 1), part("B", 0), part("C", -2)]);
    assert.deepEqual(result.map((p) => p.article_number), ["C", "B"]);
  });

  it("sorts furthest below the minimum first, then by article number", () => {
    const result = lowStockParts([
      part("Z", 2, 4), part("B", 0, 2), part("A", 1, 10), part("Q", 0),
    ]);
    assert.deepEqual(result.map((p) => p.article_number), ["A", "B", "Z", "Q"]);
  });

  it("handles decimal quantities", () => {
    const result = lowStockParts([part("OLJA", 49.5, 50), part("SLANG", 10.25, 10)]);
    assert.deepEqual(result.map((p) => p.article_number), ["OLJA"]);
  });

  it("returns an empty list when no part is low", () => {
    assert.deepEqual(lowStockParts([part("A", 10, 2)]), []);
    assert.deepEqual(lowStockParts([]), []);
  });
});

describe("openWorkOrders", () => {
  it("keeps open orders only, newest first", () => {
    const orders = [
      { id: "1", order_number: "WO-1", description: null, status: "open", created_at: "2026-11-30T08:00:00Z" },
      { id: "2", order_number: "WO-2", description: null, status: "closed", created_at: "2026-11-30T09:00:00Z" },
      { id: "3", order_number: "WO-3", description: null, status: "open", created_at: "2026-11-30T10:00:00Z" },
    ] as WorkOrder[];
    assert.deepEqual(openWorkOrders(orders).map((o) => o.order_number), ["WO-3", "WO-1"]);
  });
});

describe("pendingReconciliations", () => {
  it("keeps pending reconciliations only, newest first", () => {
    const result = pendingReconciliations([
      reconciliation("old", "pending", "2026-11-28T10:00:00Z"),
      reconciliation("done", "approved", "2026-11-30T10:00:00Z"),
      reconciliation("new", "pending", "2026-11-30T09:00:00Z"),
    ]);
    assert.deepEqual(result.map((r) => r.id), ["new", "old"]);
  });
});

describe("latestWithdrawals", () => {
  it("returns the 10 newest withdrawals, newest first", () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      withdrawal(`w${i}`, "wo", `2026-11-30T10:${String(i).padStart(2, "0")}:00Z`),
    );
    const result = latestWithdrawals(items);
    assert.equal(result.length, 10);
    assert.equal(result[0]?.id, "w11");
    assert.equal(result[9]?.id, "w2");
  });

  it("compares times, not strings, when the precision differs", () => {
    const result = latestWithdrawals([
      withdrawal("earlier", "wo", "2026-11-30T10:00:00.900000+00:00"),
      withdrawal("later", "wo", "2026-11-30T10:00:01+00:00"),
    ]);
    assert.deepEqual(result.map((w) => w.id), ["later", "earlier"]);
  });

  it("does not modify the input list", () => {
    const items = [withdrawal("a", "wo", "2026-11-29T10:00:00Z"), withdrawal("b", "wo", "2026-11-30T10:00:00Z")];
    latestWithdrawals(items);
    assert.deepEqual(items.map((w) => w.id), ["a", "b"]);
  });
});

describe("withdrawalCountByWorkOrder", () => {
  it("counts withdrawals per work order", () => {
    const counts = withdrawalCountByWorkOrder([
      withdrawal("1", "A", "2026-11-30T10:00:00Z"),
      withdrawal("2", "A", "2026-11-30T10:00:00Z"),
      withdrawal("3", "B", "2026-11-30T10:00:00Z"),
    ]);
    assert.equal(counts.get("A"), 2);
    assert.equal(counts.get("B"), 1);
    assert.equal(counts.get("C"), undefined);
  });
});
