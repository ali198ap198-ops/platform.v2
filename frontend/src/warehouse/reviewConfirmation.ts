import type { Part, Reconciliation, ReviewDecision } from "../shared/types";
// The .ts extension lets `node --test` load this module directly
// (tsconfig allows it); Vite resolves it as usual.
import { formatDifference } from "../shared/utils.ts";
import { formatNumber } from "../shared/quantities.ts";
import { balanceAt } from "../shared/locations.ts";

type Counted = Pick<Reconciliation, "status" | "expected_quantity" | "location_id" | "lot_id">;

// A pending reconciliation is stale when the part's stock at the counted
// location has changed since the count. The backend refuses to approve it
// (409), so the UI blocks approval; rejecting it is still allowed. A count
// of one batch or serial number compares the lot's balance, which the
// parts list does not hold: the backend's check on approval decides.
export function isStaleReconciliation(
  item: Counted,
  part: Pick<Part, "stock_balances"> | undefined,
): boolean {
  return (
    item.status === "pending" &&
    !item.lot_id &&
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

// The backend refuses (409) to let whoever registered a count approve it.
export function isOwnCount(item: Pick<Reconciliation, "created_by">, userId: string): boolean {
  return item.created_by === userId;
}

export const OWN_COUNT_HINT = "Du registrerade räkningen. Någon annan måste godkänna den.";

// Shown before a review is sent. Both decisions are final, and approval
// overwrites the stock at the location, so the text states exactly what
// will happen.
export function reviewConfirmationText(
  item: Pick<Reconciliation, "expected_quantity" | "actual_quantity" | "lot_number">,
  part: Pick<Part, "article_number" | "tracking"> | undefined,
  decision: ReviewDecision,
  locationName?: string,
): string {
  const lot = item.lot_number
    ? ` ${part?.tracking === "serial" ? "serienummer" : "batch"} ${item.lot_number}`
    : "";
  const article = `${part?.article_number ?? "artikeln"}${lot}`;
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
