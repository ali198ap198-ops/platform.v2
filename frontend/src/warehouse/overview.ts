import type { Part, PartWithdrawal, Reconciliation, WorkOrder } from "../shared/types";

export const LATEST_WITHDRAWALS_LIMIT = 10;

function newestFirst<T extends { created_at: string }>(items: T[]): T[] {
  // Compare as times: the API's ISO strings may differ in precision.
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function openWorkOrders(workOrders: WorkOrder[]): WorkOrder[] {
  return newestFirst(workOrders.filter((order) => order.status === "open"));
}

/**
 * Parts that need ordering: below their minimum level, or out of stock
 * (zero or less) when they have no minimum. Furthest below the minimum
 * first, then by article number.
 */
export function lowStockParts(parts: Part[]): Part[] {
  const shortage = (part: Part) => part.stock_quantity - (part.min_level ?? 0);
  return parts
    .filter((part) => part.below_minimum || part.stock_quantity <= 0)
    .sort(
      (a, b) =>
        shortage(a) - shortage(b) ||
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
