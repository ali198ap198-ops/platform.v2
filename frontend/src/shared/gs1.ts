// GS1 element strings: the barcodes (GS1-128, GS1 DataMatrix, GS1 QR) that
// carry a GTIN together with a batch, a serial number and dates, as on
// supplier labels. One scan then gives the part, its lot and its
// best-before date. Pure functions, tested in tests/lots.test.ts.

// Group Separator: the FNC1 between variable-length fields, as scanners
// send it.
const GS = "\u001d";

// Symbology identifiers some scanners put first: GS1-128, GS1 DataMatrix,
// GS1 QR and GS1 DotCode.
const SYMBOLOGY_PREFIX = /^\](C1|d2|Q3|J1|e0)/;

// Application identifiers this app reads, with their data length: a number
// is fixed, otherwise [maximum] for a variable field ended by GS.
const KNOWN: Record<string, number | [number]> = {
  "00": 18,
  "01": 14,
  "02": 14,
  "10": [20],
  "11": 6,
  "12": 6,
  "13": 6,
  "15": 6,
  "16": 6,
  "17": 6,
  "21": [20],
  "30": [8],
  "37": [8],
};

export type Gs1 = {
  // GTIN-14 of the trade item.
  gtin: string | null;
  batch: string | null;
  serial: string | null;
  // ISO date: best before (15), else expiry (17).
  bestBefore: string | null;
  // Count of units in the package (30 or 37).
  count: number | null;
};

/** The full year for GS1's two-digit year, by the GS1 rule: within 49
 * years ahead or 50 years back of `currentYear`. */
export function gs1Year(yy: number, currentYear: number): number {
  const century = Math.floor(currentYear / 100) * 100;
  const difference = yy - (currentYear % 100);
  if (difference >= 51) return century - 100 + yy;
  if (difference <= -50) return century + 100 + yy;
  return century + yy;
}

/** YYMMDD as an ISO date; day 00 is the last day of the month. */
export function gs1Date(value: string, currentYear: number): string | null {
  if (!/^\d{6}$/.test(value)) return null;
  const year = gs1Year(Number(value.slice(0, 2)), currentYear);
  const month = Number(value.slice(2, 4));
  let day = Number(value.slice(4, 6));
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day === 0) day = lastDay;
  if (day > lastDay) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function fields(text: string): [string, string][] | null {
  // Human-readable form: (01)07350012010010(17)270114(10)DOT4-2611
  if (text.startsWith("(")) {
    const pairs: [string, string][] = [];
    const pattern = /\((\d{2,4})\)([^(]*)/g;
    let consumed = 0;
    for (const match of text.matchAll(pattern)) {
      if (match.index !== consumed) return null;
      const [, ai = "", value = ""] = match;
      const length = KNOWN[ai];
      const fits =
        length === undefined ||
        (typeof length === "number" ? value.length === length : value.length > 0 && value.length <= length[0]);
      if (!fits) return null;
      pairs.push([ai, value]);
      consumed = match.index + match[0].length;
    }
    return consumed === text.length && pairs.length > 0 ? pairs : null;
  }

  const pairs: [string, string][] = [];
  let rest = text;
  while (rest.length > 0) {
    if (rest.startsWith(GS)) {
      rest = rest.slice(1);
      continue;
    }
    const ai = rest.slice(0, 2);
    const length = KNOWN[ai];
    if (length === undefined) return pairs.length > 0 ? pairs : null;
    rest = rest.slice(2);
    if (typeof length === "number") {
      if (rest.length < length) return null;
      pairs.push([ai, rest.slice(0, length)]);
      rest = rest.slice(length);
    } else {
      const end = rest.indexOf(GS);
      const value = end === -1 ? rest : rest.slice(0, end);
      if (value.length === 0 || value.length > length[0]) return null;
      pairs.push([ai, value]);
      rest = end === -1 ? "" : rest.slice(end + 1);
    }
  }
  return pairs;
}

/**
 * The GS1 fields of a scanned code, or null when it is not a GS1 element
 * string. A plain code (an EAN-13, an article number) is never read as one:
 * the text must carry a symbology identifier, a separator, the
 * parenthesised form, or start with a GTIN followed by another field.
 */
export function parseGs1(scanned: string, currentYear = new Date().getFullYear()): Gs1 | null {
  let text = scanned.trim();
  const prefixed = SYMBOLOGY_PREFIX.test(text);
  text = text.replace(SYMBOLOGY_PREFIX, "");
  const looksGs1 =
    prefixed ||
    text.includes(GS) ||
    text.startsWith("(") ||
    /^01\d{14}(10|11|15|17|21|30|37)/.test(text);
  if (!looksGs1) return null;

  const pairs = fields(text);
  if (!pairs) return null;
  const value = (ai: string) => pairs.find(([key]) => key === ai)?.[1] ?? null;
  const gtin = value("01") ?? value("02");
  const count = value("30") ?? value("37");
  const result: Gs1 = {
    gtin: gtin && /^\d{14}$/.test(gtin) ? gtin : null,
    batch: value("10"),
    serial: value("21"),
    bestBefore:
      (value("15") && gs1Date(value("15")!, currentYear)) ||
      (value("17") && gs1Date(value("17")!, currentYear)) ||
      null,
    count: count && /^\d+$/.test(count) ? Number(count) : null,
  };
  return result.gtin || result.batch || result.serial ? result : null;
}

/** The codes a GTIN-14 may be stored as on a part: itself, and the
 * EAN-13, UPC-A or EAN-8 it pads with leading zeros. */
export function gtinCandidates(gtin: string): string[] {
  const candidates = [gtin];
  for (const length of [13, 12, 8]) {
    const padding = gtin.slice(0, 14 - length);
    if (/^0*$/.test(padding)) candidates.push(gtin.slice(14 - length));
  }
  return candidates;
}

type WithBarcodes = { barcodes?: { code: string; factor: number }[] };

/** The part whose barcode is the GS1 code's GTIN (in any of its forms),
 * and the units one scan means; null when no part has it. */
export function partForGs1<P extends WithBarcodes>(parts: P[], gs1: Gs1): { part: P; quantity: number } | null {
  if (!gs1.gtin) return null;
  const candidates = new Set(gtinCandidates(gs1.gtin));
  for (const part of parts) {
    const barcode = (part.barcodes ?? []).find((item) => candidates.has(item.code.trim()));
    if (barcode) return { part, quantity: barcode.factor };
  }
  return null;
}
