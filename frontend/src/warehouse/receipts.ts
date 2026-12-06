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

type RandomSource = Pick<Crypto, "getRandomValues"> & Partial<Pick<Crypto, "randomUUID">>;

// A new Idempotency-Key (UUID v4) for one logical receipt. randomUUID only
// exists in secure contexts (https or localhost), so a demo opened over
// plain http on a LAN address falls back to getRandomValues.
export function newIdempotencyKey(source: RandomSource = globalThis.crypto): string {
  if (typeof source.randomUUID === "function") return source.randomUUID();

  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
