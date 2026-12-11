// Purchasing helpers: suggestions per supplier, the order as text for an
// e-mail, and what is still to come. Pure, tested in tests/purchasing.test.ts.

import { formatQuantity } from "../shared/quantities.ts";
import type { Part, PurchaseOrder, PurchaseOrderStatus, PurchaseSuggestion, Supplier } from "../shared/types";

export const ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  draft: "Utkast",
  ordered: "Beställd",
  received: "Mottagen",
  cancelled: "Makulerad",
};

// The status pill's colour class (design/components.css).
export const ORDER_STATUS_PILL: Record<PurchaseOrderStatus, string> = {
  draft: "info",
  ordered: "warning",
  received: "success",
  cancelled: "",
};

export type SuggestionGroup = {
  // null: parts without a supplier.
  supplierId: string | null;
  supplierName: string | null;
  suggestions: PurchaseSuggestion[];
};

/** Suggestions per supplier, by name; parts without a supplier last. */
export function groupSuggestions(suggestions: PurchaseSuggestion[]): SuggestionGroup[] {
  const groups = new Map<string | null, SuggestionGroup>();
  for (const suggestion of suggestions) {
    const key = suggestion.supplier_id;
    let group = groups.get(key);
    if (!group) {
      group = { supplierId: key, supplierName: suggestion.supplier_name, suggestions: [] };
      groups.set(key, group);
    }
    group.suggestions.push(suggestion);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.supplierId === null) return 1;
    if (b.supplierId === null) return -1;
    return (a.supplierName ?? "").localeCompare(b.supplierName ?? "", "sv");
  });
}

/** What is still to come on an order line (never below zero). */
export function remaining(line: { quantity: number; received_quantity: number }): number {
  return Math.max(0, Math.round((line.quantity - line.received_quantity) * 1000) / 1000);
}

/** Whether every line has come in. */
export function fullyReceived(order: PurchaseOrder): boolean {
  return order.lines.every((line) => remaining(line) === 0);
}

/** The order as plain text, for an e-mail or to paste into the supplier's
 * web shop. Uses the supplier's article number where there is one. */
export function orderText(order: PurchaseOrder, supplier: Supplier | undefined, partsById: Map<string, Part>): string {
  const rows = order.lines.map((line) => {
    const part = partsById.get(line.part_id);
    const number = part?.supplier_article_number || part?.article_number || "";
    const ours = part && part.supplier_article_number ? ` (vårt nr ${part.article_number})` : "";
    const quantity = formatQuantity(line.quantity, part?.unit ?? "st");
    return `${quantity}  ${number}  ${part?.name ?? ""}${ours}`.trim();
  });
  return [
    `Beställning ${order.number}`,
    supplier?.customer_number ? `Kundnummer: ${supplier.customer_number}` : null,
    order.expected_date ? `Önskat leveransdatum: ${order.expected_date}` : null,
    "",
    ...rows,
    order.note ? `\n${order.note}` : null,
    "",
    "Ange gärna beställningsnumret på följesedeln.",
  ]
    .filter((row) => row !== null)
    .join("\n");
}

/** A mailto: link with the order, or null without an e-mail address. */
export function orderMailto(order: PurchaseOrder, supplier: Supplier | undefined, partsById: Map<string, Part>): string | null {
  if (!supplier?.email) return null;
  const subject = `Beställning ${order.number}`;
  return `mailto:${encodeURIComponent(supplier.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    orderText(order, supplier, partsById),
  )}`;
}
