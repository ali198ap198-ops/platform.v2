import type { Part, Reconciliation, ReviewDecision } from "./types";
// The .ts extension lets `node --test` load this module directly
// (tsconfig allows it); Vite resolves it as usual.
import { formatDifference } from "./utils.ts";
import { formatNumber } from "./quantities.ts";

// A pending reconciliation is stale when the part's stock has changed since
// the count. The backend refuses to approve it (409), so the UI blocks
// approval; rejecting it is still allowed.
export function isStaleReconciliation(
  item: Pick<Reconciliation, "status" | "expected_quantity">,
  part: Pick<Part, "stock_quantity"> | undefined,
): boolean {
  return (
    item.status === "pending" &&
    part !== undefined &&
    part.stock_quantity !== item.expected_quantity
  );
}

export function canApproveReconciliation(
  item: Pick<Reconciliation, "status" | "expected_quantity">,
  part: Pick<Part, "stock_quantity"> | undefined,
): boolean {
  return item.status === "pending" && !isStaleReconciliation(item, part);
}

export const STALE_APPROVAL_HINT =
  "Saldot har ändrats sedan räkningen. Avslå och registrera en ny räkning.";

// Shown before a review is sent. Both decisions are final, and approval
// overwrites the stock, so the text states exactly what will happen.
export function reviewConfirmationText(
  item: Pick<Reconciliation, "expected_quantity" | "actual_quantity">,
  part: Pick<Part, "article_number"> | undefined,
  decision: ReviewDecision,
): string {
  const article = part?.article_number ?? "artikeln";

  if (decision === "approved") {
    const difference = formatDifference(item.expected_quantity, item.actual_quantity);
    return (
      `Godkänn avstämningen för ${article}? Lagersaldot ändras från ` +
      `${formatNumber(item.expected_quantity)} till ${formatNumber(item.actual_quantity)} (differens ${difference}). ` +
      "Beslutet kan inte ångras."
    );
  }

  // Rejecting never touches the stock, which may differ from
  // expected_quantity if the count is stale, so no number is shown.
  return `Avslå avstämningen för ${article}? Lagret ändras inte. Beslutet kan inte ångras.`;
}
