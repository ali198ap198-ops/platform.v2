import { formatQuantity, roundQuantity } from "../shared/quantities.ts";

// Limit of POST /workshop/receipts (backend/app/workshop/schemas.py). The
// quantity is checked with parseQuantity (quantities.ts).
export const MAX_RECEIPT_REFERENCE_LENGTH = 100;

// Trimmed like the backend does; an empty reference is sent as null.
export function normalizeReceiptReference(value: string): string | null {
  return value.trim() || null;
}

export function receiptStockPreview(currentStock: number, quantity: number, unit = "st"): string {
  return `Registrerat saldo ${formatQuantity(currentStock, unit)}, efter inleverans ${formatQuantity(
    roundQuantity(currentStock + quantity),
    unit,
  )}.`;
}
