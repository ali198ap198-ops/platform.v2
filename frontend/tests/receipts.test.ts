// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { newIdempotencyKey } from "../src/api/idempotency.ts";
import { MAX_RECEIPT_REFERENCE_LENGTH, normalizeReceiptReference, receiptStockPreview } from "../src/warehouse/receipts.ts";

describe("normalizeReceiptReference", () => {
  it("trims the reference", () => {
    assert.equal(normalizeReceiptReference("  FS-1001 "), "FS-1001");
  });

  it("sends an empty reference as null", () => {
    assert.equal(normalizeReceiptReference(""), null);
    assert.equal(normalizeReceiptReference("   "), null);
  });

  it("matches the backend's length limit", () => {
    assert.equal(MAX_RECEIPT_REFERENCE_LENGTH, 100);
  });
});

describe("receiptStockPreview", () => {
  it("shows the stock before and after the receipt", () => {
    assert.equal(
      receiptStockPreview(3, 5),
      "Registrerat saldo 3 st, efter inleverans 8 st.",
    );
  });

  it("adds decimals exactly and writes them the Swedish way", () => {
    assert.equal(
      receiptStockPreview(0.1, 0.2, "l"),
      "Registrerat saldo 0,1 l, efter inleverans 0,3 l.",
    );
  });
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newIdempotencyKey", () => {
  it("returns a UUID v4, as the backend requires", () => {
    assert.match(newIdempotencyKey(), UUID_V4);
  });

  it("returns a new key every time", () => {
    const keys = new Set(Array.from({ length: 1000 }, () => newIdempotencyKey()));
    assert.equal(keys.size, 1000);
  });

  it("uses randomUUID when available", () => {
    const source = {
      randomUUID: () => "11111111-2222-4333-8444-555555555555" as const,
      getRandomValues: () => {
        throw new Error("should not be used");
      },
    };
    assert.equal(newIdempotencyKey(source as never), "11111111-2222-4333-8444-555555555555");
  });

  it("falls back to getRandomValues outside secure contexts", () => {
    // e.g. the demo opened over plain http on a LAN address.
    const source = {
      getRandomValues: <T extends ArrayBufferView>(array: T) =>
        globalThis.crypto.getRandomValues(array as never) as T,
    };
    const keys = new Set(Array.from({ length: 200 }, () => newIdempotencyKey(source as never)));
    assert.equal(keys.size, 200);
    for (const key of keys) assert.match(key, UUID_V4);
  });

  it("sets the version and variant bits in the fallback", () => {
    const zeros = { getRandomValues: <T,>(array: T) => array };
    assert.equal(newIdempotencyKey(zeros as never), "00000000-0000-4000-8000-000000000000");
    const ones = {
      getRandomValues: (array: Uint8Array) => array.fill(0xff),
    };
    assert.equal(newIdempotencyKey(ones as never), "ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
});
