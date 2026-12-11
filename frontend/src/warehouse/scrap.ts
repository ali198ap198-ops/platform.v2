// Kassera: writing goods off as a reconciliation. Pure, tested in
// tests/scrap.test.ts.
import type { ReconciliationCreate } from "../shared/types";

export const SCRAP_REASONS = ["Skadad", "Utgånget datum", "Felaktig", "Returnerad till leverantör", "Annat"] as const;

/** The reconciliation that writes `quantity` off a balance: counted is
 * what is left. Null when more is written off than there is. */
export function scrapRequest(
  partId: string,
  balance: number,
  quantity: number,
  reason: string,
  note: string,
  where: { location_id: string; lot_number?: string | null },
): ReconciliationCreate | null {
  const left = Math.round((balance - quantity) * 1000) / 1000;
  if (quantity <= 0 || left < 0) return null;
  return {
    part_id: partId,
    actual_quantity: left,
    notes: `Kasserat: ${reason}${note.trim() ? ` – ${note.trim()}` : ""}`,
    location_id: where.location_id,
    lot_number: where.lot_number ?? null,
  };
}

