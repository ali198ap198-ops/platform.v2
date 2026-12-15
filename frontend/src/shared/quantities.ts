// Quantities in a part's unit: whole pieces, or litres, metres and
// kilograms with up to three decimals (backend schemas.Quantity). They
// arrive as JSON numbers.

// Largest quantity the backend's numeric(12, 3) columns hold.
export const MAX_QUANTITY = 999_999_999.999;

export type UnitInfo = { unit?: string; whole_units?: boolean };

/** Rounded to the three decimals the backend keeps, so sums of decimals
 * (0.1 + 0.2) compare and print as the backend's values do. */
export function roundQuantity(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * What the user typed, as a quantity the part allows, or null.
 *
 * A comma or a point is the decimal separator. Whole-unit parts take whole
 * numbers only; others at most three decimals. `allowZero` is for counts
 * and minimum levels, where zero is a real value.
 */
export function parseQuantity(text: string, part: UnitInfo | null, allowZero = false): number | null {
  const cleaned = text.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const [, decimals = ""] = cleaned.split(".");
  const whole = part?.whole_units ?? true;
  if (whole ? decimals.replace(/0+$/, "") !== "" : decimals.length > 3) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value > MAX_QUANTITY) return null;
  if (value === 0 && !allowZero) return null;
  return roundQuantity(value);
}

/** Why the text is not a quantity of the part, in Swedish, or "". */
export function quantityProblem(text: string, part: UnitInfo | null, allowZero = false): string {
  if (text.trim() === "" || parseQuantity(text, part, allowZero) !== null) return "";
  const unit = part?.unit ?? "st";
  return (part?.whole_units ?? true)
    ? `Ange ett heltal${allowZero ? "" : " större än 0"} (${unit}).`
    : `Ange ett tal${allowZero ? "" : " större än 0"} med högst tre decimaler (${unit}).`;
}

/** 2.5, "l" -> "2,5 l"; 1200, "st" -> "1 200 st". */
export function formatQuantity(value: number, unit = "st"): string {
  return `${formatNumber(value)} ${unit}`;
}

/** A quantity without unit, Swedish style: "2,5", "1 200", "-3". The
 * locale's minus sign (U+2212) is written as an ordinary hyphen-minus, as
 * everywhere else in the app. */
export function formatNumber(value: number): string {
  return roundQuantity(value)
    .toLocaleString("sv-SE", { maximumFractionDigits: 3 })
    .replace("\u2212", "-");
}

/** A difference with its sign: "+2", "-0,5", "0". */
export function formatSigned(value: number): string {
  const rounded = roundQuantity(value);
  return rounded > 0 ? `+${formatNumber(rounded)}` : formatNumber(rounded);
}

/** The input step for the part's quantities. */
export function quantityStep(part: UnitInfo | null): string {
  return (part?.whole_units ?? true) ? "1" : "0.001";
}
