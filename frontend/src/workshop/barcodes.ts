// Barcodes of a part: the same rules as backend/app/workshop/barcodes.py,
// checked here first so a mistyped code gets a Swedish message at once.
// The backend stays the authority.

export type BarcodeSymbology =
  | "ean13"
  | "ean8"
  | "upca"
  | "code128"
  | "code39"
  | "qr"
  | "datamatrix"
  | "other";

export const SYMBOLOGY_LABELS: Record<BarcodeSymbology, string> = {
  ean13: "EAN-13",
  ean8: "EAN-8",
  upca: "UPC-A",
  code128: "Code 128",
  code39: "Code 39",
  qr: "QR-kod",
  datamatrix: "Data Matrix",
  other: "Annan",
};

const LENGTHS: Partial<Record<BarcodeSymbology, number>> = { ean13: 13, ean8: 8, upca: 12 };

/** The GS1 check digit for the digits before it (weights 3, 1 from the right). */
export function gtinCheckDigit(body: string): number {
  let total = 0;
  Array.from(body)
    .reverse()
    .forEach((digit, position) => {
      total += Number(digit) * (position % 2 === 0 ? 3 : 1);
    });
  return (10 - (total % 10)) % 10;
}

/** Why the code is not a valid barcode of the symbology, in Swedish, or "". */
export function barcodeProblem(symbology: BarcodeSymbology, code: string): string {
  const value = code.trim();
  if (!value) return "Ange koden.";
  const length = LENGTHS[symbology];
  if (length !== undefined) {
    const name = SYMBOLOGY_LABELS[symbology];
    if (!/^\d+$/.test(value) || value.length !== length) {
      return `En ${name}-kod har exakt ${length} siffror.`;
    }
    if (gtinCheckDigit(value.slice(0, -1)) !== Number(value.slice(-1))) {
      return `Kontrollsiffran stämmer inte. Kontrollera ${name}-koden.`;
    }
    return "";
  }
  if (symbology === "code39" && !/^[0-9A-Z \-.$/+%]+$/.test(value)) {
    return "Code 39 har bara siffror, versaler, mellanslag och - . $ / + %.";
  }
  return "";
}

/**
 * The symbology a typed or scanned code most likely has, from its length:
 * 13 digits EAN-13, 8 digits EAN-8, 12 digits UPC-A (so a wrong check
 * digit is reported instead of the code passing as another type), other
 * printable text Code 128. The user can change it before saving.
 */
export function guessSymbology(code: string): BarcodeSymbology {
  const value = code.trim();
  if (/^\d{13}$/.test(value)) return "ean13";
  if (/^\d{8}$/.test(value)) return "ean8";
  if (/^\d{12}$/.test(value)) return "upca";
  return /^[\x20-\x7e]+$/.test(value) ? "code128" : "other";
}
