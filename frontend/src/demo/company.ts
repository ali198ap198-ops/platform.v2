// The company as seller on customer documents, and the office's check
// for invoice leakage before invoicing (billing.py company_details /
// seller_lines, work_order_service.billing_check).

import { Fail, nowIso, record, type Body, type State } from "./core.ts";
import { orderDetail, updatePrices } from "./orders.ts";

export const COMPANY_FIELDS: Record<string, [string, number]> = {
  legal_name: ["[FYLL I: BOLAGSNAMN]", 200],
  org_number: ["[FYLL I: ORG.NR]", 20],
  vat_number: ["[FYLL I: MOMSREG.NR]", 20],
  address: ["[FYLL I: ADRESS]", 300],
  phone: ["[FYLL I: TELEFON]", 50],
  email: ["[FYLL I: E-POST]", 255],
  bankgiro: ["[FYLL I: BANKGIRO]", 20],
  payment_terms: ["[FYLL I: BETALNINGSVILLKOR]", 200],
};

type Details = Record<string, string | boolean | null>;

export function companyDetails(state: State): Details {
  const stored = (state.companyDetails ?? {}) as Details;
  const result: Details = {};
  for (const field of Object.keys(COMPANY_FIELDS)) result[field] = (stored[field] as string | null) || null;
  result.f_skatt = typeof stored.f_skatt === "boolean" ? stored.f_skatt : null;
  return result;
}

export function updateCompanyDetails(state: State, userId: string, body: Body): Details {
  const before = companyDetails(state);
  const cleaned: Details = {};
  for (const [field, [, max]] of Object.entries(COMPANY_FIELDS)) {
    const value = body[field];
    if (value !== undefined && value !== null && typeof value !== "string") throw new Fail(422, `${field} must be text`);
    const text = (value ?? "").trim();
    if (text.length > max) throw new Fail(422, `String should have at most ${max} characters`);
    cleaned[field] = text || null;
  }
  const fSkatt = body.f_skatt;
  if (fSkatt !== undefined && fSkatt !== null && typeof fSkatt !== "boolean") throw new Fail(422, "f_skatt must be true, false or null");
  cleaned.f_skatt = (fSkatt as boolean | null | undefined) ?? null;
  const changes: Record<string, unknown> = {};
  for (const field of Object.keys(cleaned)) {
    if (before[field] !== cleaned[field]) changes[field] = { from: before[field], to: cleaned[field] };
  }
  state.companyDetails = cleaned;
  if (Object.keys(changes).length) record(state, "company_details.changed", userId, "workshop_settings", null, { changes });
  return companyDetails(state);
}

/** The seller's lines on a customer document, placeholders for what is missing. */
export function sellerLines(state: State, fallbackName: string): string[] {
  const details = companyDetails(state);
  const value = (field: string) => (details[field] as string | null) || COMPANY_FIELDS[field]![0];
  const name = (details.legal_name as string | null) || fallbackName || COMPANY_FIELDS.legal_name![0];
  const fSkatt = details.f_skatt === true ? "Godkänd för F-skatt" : details.f_skatt === false ? "Ej godkänd för F-skatt" : "[FYLL I: F-SKATT]";
  return [
    `${name} · Org.nr ${value("org_number")} · Momsreg.nr ${value("vat_number")} · ${fSkatt}`,
    `${value("address")} · Tel ${value("phone")} · ${value("email")} · Bankgiro ${value("bankgiro")}`,
  ];
}

export function sellerName(state: State, fallbackName: string): string {
  return (companyDetails(state).legal_name as string | null) || fallbackName;
}

export function paymentTerms(state: State): string {
  return (companyDetails(state).payment_terms as string | null) || COMPANY_FIELDS.payment_terms![0];
}

const MANY_HOURS = 3;
const LOW_MARGIN = 1.15;
const HOURS_SHORTFALL = 0.75;
const comma = (value: number, places: number) => value.toFixed(places).replace(".", ",");

export function billingCheck(state: State, orderId: string) {
  const detail = orderDetail(state, orderId);
  const lines = detail.basis.lines as unknown as { kind: string; quantity: string; unit_price: string | null; discount_percent: string; description: string; ref_id: string | null; unit: string }[];
  const warnings: { code: string; text: string }[] = [];
  const labor = lines.find((line) => line.kind === "labor");
  const parts = lines.filter((line) => line.kind === "part");
  const hours = Number(labor?.quantity ?? 0);
  if (hours >= MANY_HOURS && parts.length === 0) {
    warnings.push({ code: "hours_without_parts", text: `${String(hours).replace(".", ",")} h arbete men inget material. Har delar tagits utan att registreras?` });
  }
  for (const line of lines) {
    if (line.unit_price !== null && Number(line.unit_price) === 0) warnings.push({ code: "zero_price", text: `${line.description} står på 0 kr.` });
  }
  for (const line of parts) {
    const cost = state.parts.find((part) => part.id === line.ref_id)?.purchase_price;
    if (cost === null || cost === undefined || line.unit_price === null || Number(line.unit_price) === 0) continue;
    const sold = Number(line.unit_price) * (1 - Number(line.discount_percent) / 100);
    if (sold < cost * LOW_MARGIN) {
      warnings.push({ code: "low_margin", text: `Låg marginal på ${line.description}: säljs för ${comma(sold, 2)} kr/${line.unit}, inköp ${comma(cost, 2)} kr.` });
    }
  }
  const order = detail.work_order;
  if (order.billed_hours !== null && order.worked_seconds) {
    const clock = order.worked_seconds / 3600;
    if (clock >= 1 && Number(order.billed_hours) < clock * HOURS_SHORTFALL) {
      warnings.push({ code: "hours_below_clock", text: `Debiterade timmar (${String(Number(order.billed_hours)).replace(".", ",")}) är betydligt färre än klockan visade (${comma(clock, 1)} h).` });
    }
  }
  return { warnings };
}

// -------------------------
// The Företaget page (billing.update_company) and the logo
// (billing.set_company_logo, company_logo.py)
// -------------------------

export function companyDetailsResponse(state: State): Details & { logo_version: string | null } {
  return { ...companyDetails(state), logo_version: state.companyLogo?.updated_at ?? null };
}

/** The details and the prices saved together, as one Spara. */
export function updateCompany(state: State, userId: string, body: Body) {
  const details = body.details;
  const prices = body.prices;
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    throw new Fail(422, [{ loc: ["body", "details"], msg: "Field required", type: "missing" }]);
  }
  if (!prices || typeof prices !== "object" || Array.isArray(prices)) {
    throw new Fail(422, [{ loc: ["body", "prices"], msg: "Field required", type: "missing" }]);
  }
  updateCompanyDetails(state, userId, details as Body);
  const savedPrices = updatePrices(state, userId, prices as Body);
  return { details: companyDetailsResponse(state), prices: savedPrices };
}

export function setCompanyLogo(state: State, userId: string, picture: { dataUrl: string; width: number; height: number; png?: string } | null) {
  const had = Boolean(state.companyLogo);
  if (!picture && !had) return companyDetailsResponse(state);
  state.companyLogo = picture
    ? { image: picture.png ?? picture.dataUrl, jpeg: picture.dataUrl, width: picture.width, height: picture.height, updated_at: nowIso() }
    : null;
  record(state, "company_logo.changed", userId, "workshop_settings", null, { logo: !picture ? "removed" : had ? "replaced" : "added" });
  return companyDetailsResponse(state);
}

/** The logo for a PDF's header: the JPEG's bytes as hex, or null. */
export function pdfLogo(state: State): { hex: string; width: number; height: number } | null {
  const logo = state.companyLogo;
  if (!logo) return null;
  const binary = atob(logo.jpeg.split(",", 2)[1] ?? "");
  let hex = "";
  for (let index = 0; index < binary.length; index += 1) hex += binary.charCodeAt(index).toString(16).padStart(2, "0");
  return { hex, width: logo.width, height: logo.height };
}
