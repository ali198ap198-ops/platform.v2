import type { Part, PartWithdrawal, Reconciliation, WorkOrder } from "./types";

// Parts at or below this stock are listed as low. The data model has no
// reorder level per part yet, so one threshold applies to all parts.
export const LOW_STOCK_THRESHOLD = 5;

export const LATEST_WITHDRAWALS_LIMIT = 10;

function newestFirst<T extends { created_at: string }>(items: T[]): T[] {
  // Compare as times: the API's ISO strings may differ in precision.
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function openWorkOrders(workOrders: WorkOrder[]): WorkOrder[] {
  return newestFirst(workOrders.filter((order) => order.status === "open"));
}

// Lowest stock first; equal stock by article number.
export function lowStockParts(parts: Part[], threshold = LOW_STOCK_THRESHOLD): Part[] {
  return parts
    .filter((part) => part.stock_quantity <= threshold)
    .sort(
      (a, b) =>
        a.stock_quantity - b.stock_quantity ||
        a.article_number.localeCompare(b.article_number, "sv"),
    );
}

export function pendingReconciliations(reconciliations: Reconciliation[]): Reconciliation[] {
  return newestFirst(reconciliations.filter((item) => item.status === "pending"));
}

export function latestWithdrawals(
  withdrawals: PartWithdrawal[],
  limit = LATEST_WITHDRAWALS_LIMIT,
): PartWithdrawal[] {
  return newestFirst(withdrawals).slice(0, limit);
}

export function withdrawalCountByWorkOrder(withdrawals: PartWithdrawal[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of withdrawals) {
    counts.set(item.work_order_id, (counts.get(item.work_order_id) ?? 0) + 1);
  }
  return counts;
}
