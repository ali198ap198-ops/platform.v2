import type { Part, Reconciliation, ReviewDecision } from "./types";
// The .ts extension lets `node --test` load this module directly
// (tsconfig allows it); Vite resolves it as usual.
import { formatDifference } from "./utils.ts";
import { formatNumber } from "./quantities.ts";
import { balanceAt } from "./locations.ts";

type Counted = Pick<Reconciliation, "status" | "expected_quantity" | "location_id">;

// A pending reconciliation is stale when the part's stock at the counted
// location has changed since the count. The backend refuses to approve it
// (409), so the UI blocks approval; rejecting it is still allowed.
export function isStaleReconciliation(
  item: Counted,
  part: Pick<Part, "stock_balances"> | undefined,
): boolean {
  return (
    item.status === "pending" &&
    part !== undefined &&
    balanceAt(part, item.location_id) !== item.expected_quantity
  );
}

export function canApproveReconciliation(
  item: Counted,
  part: Pick<Part, "stock_balances"> | undefined,
): boolean {
  return item.status === "pending" && !isStaleReconciliation(item, part);
}

export const STALE_APPROVAL_HINT =
  "Saldot har ändrats sedan räkningen. Avslå och registrera en ny räkning.";

// Shown before a review is sent. Both decisions are final, and approval
// overwrites the stock at the location, so the text states exactly what
// will happen.
export function reviewConfirmationText(
  item: Pick<Reconciliation, "expected_quantity" | "actual_quantity">,
  part: Pick<Part, "article_number"> | undefined,
  decision: ReviewDecision,
  locationName?: string,
): string {
  const article = part?.article_number ?? "artikeln";
  const where = locationName ? ` på ${locationName}` : "";

  if (decision === "approved") {
    const difference = formatDifference(item.expected_quantity, item.actual_quantity);
    return (
      `Godkänn avstämningen för ${article}${where}? Lagersaldot ändras från ` +
      `${formatNumber(item.expected_quantity)} till ${formatNumber(item.actual_quantity)} (differens ${difference}). ` +
      "Beslutet kan inte ångras."
    );
  }

  // Rejecting never touches the stock, which may differ from
  // expected_quantity if the count is stale, so no number is shown.
  return `Avslå avstämningen för ${article}${where}? Lagret ändras inte. Beslutet kan inte ångras.`;
}
