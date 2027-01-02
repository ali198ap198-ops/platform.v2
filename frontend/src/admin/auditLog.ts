// The audit log (GET /audit-log, backend/app/audit): who changed users,
// roles, passwords, prices, hours, invoicing and every adjustment of an
// invoice basis, removed travel rows and photos, customers and machines,
// stock count approvals, and how parts are traced (batches, serial
// numbers, best-before dates).

import { CHARGE_LABELS, formatCharge, PHOTO_KIND_LABELS } from "../shared/jobLogic.ts";
import type { ChargeKind, PhotoKind } from "../shared/jobTypes";
import { roleLabel, type UserRole } from "../shared/roles.ts";
import { TEMPLATE_BILLING_LABELS, type TemplateBilling } from "../shared/serviceTemplates.ts";

export type AuditEntry = {
  id: string;
  created_at: string;
  tenant_id: string | null;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown>;
  request_id: string | null;
};

// The filters offered on the page, as the backend's action names.
export const AUDIT_FILTERS: ReadonlyArray<{ label: string; actions: readonly string[] }> = [
  {
    label: "Användare och roller",
    actions: [
      "tenant.created",
      "user.created",
      "user.role_changed",
      "user.deactivated",
      "user.activated",
    ],
  },
  {
    label: "Lösenord och inloggning",
    actions: ["user.password_reset", "user.password_changed", "user.password_recovered", "user.email_changed", "session.reuse_detected"],
  },
  { label: "Priser och företaget", actions: ["part.price_changed", "prices.changed", "company_details.changed", "company_logo.changed"] },
  {
    label: "Arbetsordrar och fakturering",
    actions: [
      "work_order.hours_adjusted",
      "work_order.session_adjusted",
      "work_order.rate_adjusted",
      "work_order.charge_adjusted",
      "work_order.price_adjusted",
      "work_order.text_adjusted",
      "work_order.returned",
      "work_order.approved",
      "work_order.approval_withdrawn",
      "work_order.reopened",
      "work_order.invoiced",
      "work_order.invoice_corrected",
      "work_order.clock_stopped",
      "work_order.released",
      "work_order.emailed",
      "work_order.charge_removed",
      "work_order.material_added",
      "work_order.campaign_changed",
      "work_order.hold_added",
      "work_order.hold_changed",
      "work_order.hold_released",
      "work_order.not_charged",
      "work_order.photo_removed",
    ],
  },
  { label: "Arbetstider", actions: ["work_day.added", "work_day.adjusted", "work_day.removed", "staff_report.switched"] },
  {
    label: "Kunder och maskiner",
    actions: [
      "customer.updated",
      "customer.archived",
      "customer.restored",
      "machine.updated",
      "machine.archived",
      "machine.restored",
    ],
  },
  {
    label: "Inventering",
    actions: [
      "reconciliation.approved",
      "reconciliation.rejected",
      "stock_count.approved",
      "stock_count.recount_requested",
      "stock_count.cancelled",
    ],
  },
  { label: "Batcher och serienummer", actions: ["part.tracking_changed", "stock_lot.changed"] },
  {
    label: "Pyramid",
    actions: ["integration.settings_changed", "integration.imported", "integration.exported"],
  },
  { label: "Servicemallar", actions: ["service_template.created", "service_template.changed", "service_template.archived"] },
  { label: "Kemikalier", actions: ["chemical.added", "chemical.changed", "chemical.archived", "chemical.sheet_added", "chemical.verified"] },
  { label: "Import från fil", actions: ["setup_import.saved", "setup_import.undone"] },
  { label: "Fortnox", actions: ["economy.connected", "economy.disconnected", "economy.invoice_sent"] },
  {
    label: "Inköp",
    actions: ["purchase_order.ordered", "purchase_order.cancelled", "purchase_order.closed"],
  },
  { label: "Kampanjer", actions: ["campaign.created", "campaign.archived"] },
  { label: "Assistenten", actions: ["assistant.proposal_executed"] },
  { label: "Tillägg", actions: ["addon.switched", "addon.recorded"] },
];

const INTEGRATION_ENTITY_TEXT: Record<string, string> = {
  customers: "kunder",
  parts: "artiklar",
  invoices: "fakturaunderlag",
};

const SETUP_ENTITY_TEXT: Record<string, string> = { parts: "artiklar", customers: "kunder", machines: "maskiner", prices: "leverantörens priser" };

function integrationEntity(value: unknown): string {
  return typeof value === "string" ? INTEGRATION_ENTITY_TEXT[value] ?? value : "–";
}

// Who changed a customer or a part's price: "(import från Pyramid)".
function viaImport(entry: AuditEntry): string {
  if (entry.details.setup_import === true) return " (inläst från fil)";
  if (typeof entry.details.price_file === "string") return ` (prisfil från ${entry.details.price_file})`;
  if (entry.details.setup_import_undone === true) return " (en import ångrades)";
  return typeof entry.details.import_run_id === "string" ? " (import från Pyramid)" : "";
}

const TRACKING_TEXT: Record<string, string> = {
  none: "ingen spårning",
  batch: "batchnummer",
  serial: "serienummer",
};

function tracking(value: unknown): string {
  return typeof value === "string" ? TRACKING_TEXT[value] ?? value : "–";
}

export const PAGE_SIZE = 50;

function text(value: unknown): string {
  return value === null || value === undefined ? "–" : String(value);
}

// "125.50" -> "125,50", the Swedish decimal comma.
export function swedishNumber(value: unknown): string {
  return text(value).replace(".", ",");
}

function role(value: unknown): string {
  return typeof value === "string" ? roleLabel(value as UserRole) : "–";
}

/** ". Orsak: Glömde stoppa klockan" after a corrected time; older entries
 * have no reason. */
function because(reason: unknown): string {
  return typeof reason === "string" && reason ? `. Orsak: ${reason}` : "";
}

// A difference with its sign. Older entries hold numbers, newer ones text
// (quantities can have decimals): "2" -> "+2", "-0.5" -> "-0,5".
function signed(value: unknown): string {
  const number = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (Number.isNaN(number) || value === "") return text(value);
  return `${number > 0 ? "+" : ""}${swedishNumber(value)}`;
}

// An amount in kronor, or what "none" means for it.
function kronor(value: unknown, none = "inget"): string {
  return value === null || value === undefined ? none : `${swedishNumber(value)} kr`;
}

// The company's prices and a customer's or machine's fields, as named in
// the app.
const FIELD_LABELS: Record<string, string> = {
  hourly_rate: "timpris",
  travel_rate: "restid",
  callout_fee: "framkörning",
  mileage_rate: "milersättning",
  vat_percent: "moms",
  name: "namn",
  phone: "telefon",
  address: "adress",
  email: "e-post",
  org_number: "organisationsnummer",
  customer_number: "kundnummer",
  parts_discount_percent: "rabatt på artiklar",
  terms: "villkor",
  machine_number: "MK-nummer",
  model: "modell",
  registration_number: "reg.nr",
  year: "årsmodell",
  notes: "anteckningar",
  customer_id: "ägare",
  billing: "debitering",
  interval_hours: "intervall",
  expected_hours: "beräknad tid",
  material: "material",
  quantity: "antal",
  unit_price: "pris",
  note: "notering",
  distance_km: "avstånd",
  callout_radius_km: "fast avgift inom",
  parts_markup_percent: "påslag",
  free_support_minutes: "gratis samtal",
  auto_start_clock: "klockan startar när ordern öppnas",
};

const PERCENT_FIELDS = new Set(["vat_percent", "parts_discount_percent", "parts_markup_percent"])
const KM_FIELDS = new Set(["distance_km", "callout_radius_km"]);
const MONEY_FIELDS = new Set(["hourly_rate", "travel_rate", "callout_fee", "mileage_rate", "unit_price"]);

function fieldValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "inget";
  if (PERCENT_FIELDS.has(field)) return `${swedishNumber(Number(value))} %`;
  if (MONEY_FIELDS.has(field)) return kronor(value);
  if (KM_FIELDS.has(field)) return `${swedishNumber(Number(value))} km`;
  if (field === "billing") return `"${TEMPLATE_BILLING_LABELS[value as TemplateBilling] ?? text(value)}"`;
  if (field === "interval_hours" || field === "expected_hours") return `${swedishNumber(Number(value))} h`;
  if (field === "free_support_minutes") return `${text(value)} min`;
  if (typeof value === "boolean") return value ? "ja" : "nej";
  if (field === "quantity") return swedishNumber(Number(value));
  return `"${text(value)}"`;
}

// {field: {from, to}} as "timpris från 895 kr till 950 kr, moms från ...".
// An owner is an id: only that it changed is said.
export function describeChanges(changes: unknown): string {
  if (typeof changes !== "object" || changes === null) return "";
  return Object.entries(changes as Record<string, { from?: unknown; to?: unknown }>)
    .map(([field, change]) => {
      const label = FIELD_LABELS[field] ?? field;
      if (field === "customer_id") return "bytte ägare";
      return `${label} från ${fieldValue(field, change?.from)} till ${fieldValue(field, change?.to)}`;
    })
    .join(", ");
}

// "27 dec. 10:00–11:30", or "…–pågår" for a clock that ran.
function sessionSpan(value: unknown): string {
  const { started_at: from, ended_at: to } = (value ?? {}) as { started_at?: string | null; ended_at?: string | null };
  const at = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString("sv-SE", options);
  if (!from) return "okänd tid";
  const clock: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  return `${at(from, { day: "numeric", month: "short", ...clock })}–${to ? at(to, clock) : "pågår"}`;
}

// The same for a day at work, with how long its breaks were.
function dayText(value: unknown): string {
  const breaks = ((value ?? {}) as { breaks?: { started_at: string; ended_at: string | null }[] }).breaks ?? [];
  const minutes = breaks.reduce((sum, each) => sum + (each.ended_at ? (Date.parse(each.ended_at) - Date.parse(each.started_at)) / 60_000 : 0), 0);
  return `${sessionSpan(value)} (rast ${Math.round(minutes)} min)`;
}

// Travel rows and photos can be removed by the office as well as by whoever
// added them; say so when it was someone else's.
function addedByOther(entry: AuditEntry): string {
  const by = entry.details.added_by;
  return typeof by === "string" && by !== entry.actor_id ? ", tillagd av en annan användare" : "";
}

/** Said when whoever counted also approved, with the reason. */
function ownCount(details: Record<string, unknown>): string {
  return details.own_count_reason ? `. Egen räkning, anledning: ${text(details.own_count_reason)}` : "";
}

// One sentence in Swedish describing what was done.
export function describeEntry(entry: AuditEntry): string {
  const d = entry.details;
  switch (entry.action) {
    case "tenant.created":
      return `Skapade kundmiljön ${text(d.name)}`;
    case "user.created":
      return `Skapade användaren ${text(d.email)} (${role(d.role)})`;
    case "user.role_changed":
      return `Ändrade rollen för ${text(d.email)} från ${role(d.from)} till ${role(d.to)}`;
    case "user.deactivated":
      return `Inaktiverade ${text(d.email)}`;
    case "user.activated":
      return `Aktiverade ${text(d.email)} igen`;
    case "user.password_reset":
      return `Satte ett nytt lösenord för ${text(d.email)}`;
    case "user.password_changed":
      return "Bytte sitt eget lösenord";
    case "user.password_recovered":
      return "Valde ett nytt lösenord med en kod från e-posten";
    case "user.email_changed":
      return `Bytte sin e-postadress från ${text(d.from)} till ${text(d.to)}`;
    case "session.reuse_detected":
      return `En kopierad inloggning upptäcktes för ${text(d.email)}. Alla dess sessioner avslutades.`;
    case "part.price_changed": {
      const which = d.price === "purchase" ? "inköpspriset" : "försäljningspriset";
      return `Ändrade ${which} på ${text(d.article_number)} från ${kronor(d.from)} till ${kronor(d.to)}${viaImport(entry)}` +
        (d.markup_percent !== undefined && d.markup_percent !== null ? ` (påslag ${swedishNumber(Number(d.markup_percent))} %)` : "");
    }
    case "work_order.hours_adjusted":
      return `Justerade timmarna på order ${text(d.order_number)} från ${swedishNumber(d.from)} h till ${swedishNumber(d.to)} h`;
    case "work_order.session_adjusted":
      return `Ändrade ett arbetspass på order ${text(d.order_number)} från ${sessionSpan(d.from)} till ${sessionSpan(d.to)}${because(d.reason)}`;
    case "work_day.added":
      return `Skrev in arbetstid för ${text(d.email)}: ${sessionSpan(d.to)}${because(d.reason)}`;
    case "work_day.adjusted":
      return `Ändrade arbetstiden för ${text(d.email)} från ${dayText(d.from)} till ${dayText(d.to)}${because(d.reason)}`;
    case "work_day.removed":
      return `Tog bort arbetstiden för ${text(d.email)}: ${dayText(d.from)}`;
    case "staff_report.switched":
      return d.enabled ? "Slog på arbetsrapporten" : "Stängde av arbetsrapporten";
    case "work_order.rate_adjusted":
      return `Ändrade timpriset på order ${text(d.order_number)} från ${kronor(d.from, "kundens eller företagets")} till ${kronor(d.to, "kundens eller företagets")}`;
    case "work_order.charge_adjusted": {
      const kind = d.kind as ChargeKind;
      const row = kind in CHARGE_LABELS ? CHARGE_LABELS[kind].toLowerCase() : text(d.kind);
      return `Justerade ${row} på order ${text(d.order_number)}: ${describeChanges(d.changes)}`;
    }
    case "work_order.price_adjusted":
      return (
        `Ändrade priset på ${text(d.article_number)} på order ${text(d.order_number)} från ${kronor(d.from)} till ${kronor(d.to)}` +
        (d.own_price ? "" : " (listpriset)")
      );
    case "work_order.material_added":
      return (
        `Lade till glömt material på order ${text(d.order_number)}: ${text(d.quantity)} av ${text(d.article_number)}, ` +
        (d.charged === false ? "utan debitering" : `debiteras ${kronor(d.amount)}`)
      );
    case "work_order.text_adjusted":
      return `Ändrade texten till kunden på order ${text(d.order_number)}`;
    case "prices.changed":
      return `Ändrade företagets priser: ${describeChanges(d.changes)}`;
    case "company_details.changed":
      return `Ändrade företagsuppgifterna på underlagen: ${describeChanges(d.changes)}`;
    case "company_logo.changed":
      return d.logo === "removed" ? "Tog bort företagets logga" : d.logo === "replaced" ? "Bytte företagets logga" : "Lade till företagets logga";
    case "service_template.created":
      return `Lade till servicemallen ${text(d.name)}`;
    case "service_template.changed":
      return `Ändrade servicemallen ${text(d.name)}: ${describeChanges(d.changes)}`;
    case "service_template.archived":
      return `Arkiverade servicemallen ${text(d.name)}`;
    case "customer.updated":
      return `Ändrade kunden ${text(d.name)}: ${describeChanges(d.changes)}${viaImport(entry)}`;
    case "customer.archived":
      return `Arkiverade kunden ${text(d.name)}`;
    case "customer.restored":
      return `Återställde kunden ${text(d.name)}`;
    case "machine.updated":
      return `Ändrade maskinen ${text(d.machine_number)}: ${describeChanges(d.changes)}`;
    case "machine.archived":
      return `Arkiverade maskinen ${text(d.machine_number)}`;
    case "machine.restored":
      return `Återställde maskinen ${text(d.machine_number)}`;
    case "work_order.emailed": {
      const what = { service_report: "servicerapporten", invoice_basis: "fakturaunderlaget", job_sheet: "arbetsordern" }[
        String(d.document)
      ];
      const to = Array.isArray(d.to) ? d.to.join(", ") : text(d.to);
      return `Mejlade ${what ?? text(d.document)} för order ${text(d.order_number)} till ${to}`;
    }
    case "work_order.returned":
      return `Begärde komplettering av order ${text(d.order_number)}: ${text(d.comment)}`;
    case "work_order.approved":
      return `Godkände order ${text(d.order_number)} för fakturering`;
    case "work_order.approval_withdrawn":
      return `Order ${text(d.order_number)} ändrades efter godkännandet och ska granskas igen`;
    case "work_order.hold_changed":
      return `Ändrade uppgifterna om fakturan från ${text(d.supplier)} på order ${text(d.order_number)}`;
    case "work_order.reopened":
      return `Öppnade order ${text(d.order_number)} igen`;
    case "work_order.invoiced":
      return (
        `Markerade order ${text(d.order_number)} som fakturerad (${swedishNumber(d.billed_hours)} h` +
        (d.total_amount !== undefined ? `, ${kronor(d.total_amount)} inkl. moms` : "") +
        ")"
      );
    case "work_order.invoice_corrected":
      return (
        `${d.kind === "credit" ? "Krediterade" : "Makulerade"} fakturan på order ${text(d.order_number)}` +
        (d.total_amount !== undefined ? ` (${kronor(d.total_amount)} inkl. moms)` : "") +
        because(d.reason)
      );
    case "work_order.clock_stopped":
      return `Stoppade klockan för ${text(d.of_email)} på order ${text(d.order_number)}`;
    case "work_order.released":
      return `Order ${text(d.order_number)} har ingen tekniker längre: ${text(d.of_email)} är avstängd eller har fått en annan roll`;
    case "work_order.charge_removed": {
      const kind = d.kind as ChargeKind;
      const row = kind in CHARGE_LABELS ? `${CHARGE_LABELS[kind]} ${formatCharge(kind, text(d.quantity))}` : text(d.kind);
      return `Tog bort raden ${row} från order ${text(d.order_number)}${addedByOther(entry)}`;
    }
    case "work_order.campaign_changed":
      return d.to
        ? `Gav order ${text(d.order_number)} kampanjen ${text(d.to)}` + (d.from ? ` i stället för ${text(d.from)}` : "")
        : `Tog bort kampanjen ${text(d.from)} från order ${text(d.order_number)}`;
    case "work_order.hold_added":
      return `Order ${text(d.order_number)} väntar på faktura från ${text(d.supplier)}` + (d.note ? ` (${text(d.note)})` : "");
    case "work_order.hold_released":
      return `Fakturan från ${text(d.supplier)} till order ${text(d.order_number)} har kommit` + (d.price ? `, ${kronor(d.price)} till kund` : "");
    case "work_order.not_charged":
      return `Avslutade samtalet på order ${text(d.order_number)} utan faktura (${text(d.minutes)} min)`;
    case "campaign.created":
      return `Skapade kampanjen ${text(d.name)}, ${swedishNumber(Number(d.percent))} % från ${text(d.starts_on)} till ${text(d.ends_on)}`;
    case "campaign.archived":
      return `Avslutade kampanjen ${text(d.name)}`;
    case "work_order.photo_removed": {
      const kind = d.kind as PhotoKind;
      const label = kind in PHOTO_KIND_LABELS ? PHOTO_KIND_LABELS[kind].toLowerCase() : text(d.kind);
      return `Tog bort ett foto (${label}) från order ${text(d.order_number)}${addedByOther(entry)}`;
    }
    case "reconciliation.approved":
    case "reconciliation.rejected": {
      const verb = entry.action === "reconciliation.approved" ? "Godkände" : "Avslog";
      const lot = d.lot ? ` av ${text(d.lot)}` : "";
      return `${verb} en räkning${lot}: ${swedishNumber(d.counted)} räknade mot ${swedishNumber(d.expected)} i systemet (${signed(d.difference)})${ownCount(d)}`;
    }
    case "stock_count.approved": {
      const adjusted = Number(d.adjusted);
      const value = Number(d.value);
      return (
        `Godkände inventeringen ${text(d.name)}: ${swedishNumber(d.lines)} rader, ` +
        `${swedishNumber(d.adjusted)} ${adjusted === 1 ? "saldo" : "saldon"} justerade` +
        (value ? ` (${signed(d.value)} kr)` : "") +
        ownCount(d)
      );
    }
    case "stock_count.recount_requested":
      return `Skickade ${swedishNumber(d.lines)} rader i inventeringen ${text(d.name)} på omräkning`;
    case "stock_count.cancelled":
      return `Avbröt inventeringen ${text(d.name)}`;
    case "part.tracking_changed":
      return (
        `Ändrade spårningen på ${text(d.article_number)} från ${tracking(d.from)} till ${tracking(d.to)}` +
        (d.tracks_best_before ? ", med bäst före-datum" : "")
      );
    case "stock_lot.changed":
      return `Rättade bäst före för ${text(d.lot)} (${text(d.article_number)}) från ${d.best_before_from ? text(d.best_before_from) : "inget"} till ${d.best_before_to ? text(d.best_before_to) : "inget"}`;
    case "integration.settings_changed":
      return (
        "Ändrade inställningarna för Pyramid" +
        (d.export_invoices_from && typeof d.export_invoices_from === "object"
          ? `, fakturerade order exporteras från ${text((d.export_invoices_from as { to?: unknown }).to ?? "–")}`
          : "")
      );
    case "integration.imported":
      return (
        `Importerade ${integrationEntity(d.entity)} från Pyramid (${text(d.file_name)}): ` +
        `${swedishNumber(d.created)} nya, ${swedishNumber(d.updated)} ändrade, ${swedishNumber(d.linked)} kopplade`
      );
    case "setup_import.saved":
      return (
        `Läste in ${SETUP_ENTITY_TEXT[String(d.entity)] ?? text(d.entity)} från fil (${text(d.file_name)}): ` +
        `${swedishNumber(d.created)} nya, ${swedishNumber(d.updated)} ändrade` +
        (Number(d.opening_balances) ? `, ${swedishNumber(d.opening_balances)} med startsaldo` : "") +
        (Number(d.new_customers) ? `, ${swedishNumber(d.new_customers)} nya kunder` : "")
      );
    case "chemical.added":
      return `Lade till ${text(d.article_number)} ${text(d.name)} i kemikalieregistret`;
    case "chemical.changed":
      return `Ändrade kemikalien ${text(d.article_number)} ${text(d.name)}`;
    case "chemical.archived":
      return `Tog bort ${text(d.article_number)} ${text(d.name)} ur kemikalieregistret`;
    case "chemical.sheet_added":
      return `Laddade upp säkerhetsdatablad ${text(d.version_date)} för ${text(d.article_number)} ${text(d.name)}, hämtat från ${text(d.source)}`;
    case "chemical.verified":
      return `Skrev in faror och skydd från säkerhetsdatabladet för ${text(d.article_number)} ${text(d.name)}`;
    case "setup_import.undone":
      return (
        `Ångrade importen av ${SETUP_ENTITY_TEXT[String(d.entity)] ?? text(d.entity)} från fil (${text(d.file_name)})` +
        (Number(d.kept) ? `, ${swedishNumber(d.kept)} behölls` : "")
      );
    case "economy.connected":
      return `Anslöt Fortnox (${text(d.company)})`;
    case "economy.disconnected":
      return "Kopplade från Fortnox";
    case "economy.invoice_sent":
      return `Lämnade arbetsorder ${text(d.order_number)} till Fortnox som fakturautkast ${text(d.number)}`;
    case "integration.exported":
      return d.entity === "invoices"
        ? `Exporterade ${swedishNumber(d.orders)} fakturaunderlag till Pyramid (${text(d.file_name)})`
        : `Exporterade ${swedishNumber(d.records)} ${integrationEntity(d.entity)} till Pyramid (${text(d.file_name)})`;
    case "purchase_order.ordered":
      return `Beställde inköpsorder ${text(d.number)} från ${text(d.supplier)} (${swedishNumber(d.lines)} rader)`;
    case "purchase_order.cancelled":
      return `Makulerade inköpsorder ${text(d.number)} till ${text(d.supplier)}`;
    case "purchase_order.closed": {
      const missing = Array.isArray(d.missing) ? d.missing.length : 0;
      return (
        `Stängde inköpsorder ${text(d.number)} från ${text(d.supplier)}` +
        (missing > 0 ? `, ${missing} rader inte fullt levererade` : "")
      );
    }
    case "assistant.proposal_executed":
      return `Godkände assistentens förslag: ${text(d.title)}`;
    case "addon.switched":
      return `${d.enabled ? "Slog på" : "Stängde av"} tillägget ${text(d.addon)}`;
    case "addon.recorded":
      return describeAddon(d);
    default:
      return entry.action;
  }
}

// What was done in one of the add-ons (Tillägg), by details.event.
const ADDON_EVENTS: Record<string, string> = {
  basis_document: "Registrerade ett underlag",
  basis_document_withdrawn: "Tog bort ett registrerat underlag",
  basis_supplement: "Kompletterade underlaget",
  basis_included: "Markerade material som inkluderat",
  basis_rejected: "Avfärdade en skillnad på underlaget",
  basis_reversed: "Ångrade en åtgärd på underlaget",
  basis_question: "Bad teknikern kontrollera material",
  basis_answer: "Svarade på en fråga om material",
  linked_return: "Lämnade tillbaka material mot ett uttag",
  shipment_sent: "Skickade material mellan lagerplatser",
  shipment_received: "Tog emot en sändning",
  shipment_cancelled: "Tog tillbaka en sändning",
  machine_facts: "Ändrade serienummer eller mätarställning",
  payers: "Ändrade vem som betalar",
  warranty_claim: "Skapade ett garantiärende",
  warranty_sent: "Markerade ett garantiärende som skickat",
  warranty_decided: "Sparade beslut om garanti",
  warranty_paid: "Sparade ersättning för garanti",
  warranty_closed: "Stängde ett garantiärende",
  warranty_comment: "Kommenterade ett garantiärende",
  recount: "Markerade en artikel för ny räkning",
  kit_saved: "Sparade ett servicepaket",
  kit_active: "Tog ett servicepaket i bruk",
  kit_retired: "Slutade använda ett servicepaket",
  kit_planned: "Planerade ett servicepaket",
  quote_saved: "Sparade ett offertutkast",
  quote_sent: "Markerade en offert som skickad",
  quote_approved: "Sparade kundens godkännande av offert",
  quote_rejected: "Sparade kundens nej till offert",
  identification_added: "Lade till en okänd del",
  identification_decided: "Avgjorde en okänd del",
};

function describeAddon(d: Record<string, unknown>): string {
  const facts = [
    d.order_number && `order ${text(d.order_number)}`, d.part && text(d.part), d.machine && `maskin ${text(d.machine)}`, d.name && text(d.name),
    d.version && `version ${text(d.version)}`, d.supplier && text(d.supplier), d.reference && text(d.reference), d.source && `från ${text(d.source)}`,
    d.target && `till ${text(d.target)}`, d.reason && text(d.reason),
  ].filter(Boolean);
  return `${ADDON_EVENTS[String(d.event)] ?? "Tillägg"}${facts.length ? `: ${facts.join(", ")}` : ""}`;
}

// How a change without a user was made (details.via in the backend).
const VIA_LABELS: Record<string, string> = {
  kommandorad: "Kommandorad på servern",
  demodata: "Demodataskriptet",
};

// Who did it: the user's e-mail, a server command or script, or the system.
export function describeActor(entry: AuditEntry): string {
  if (entry.actor_email) return entry.actor_email;
  const via = entry.details.via;
  if (typeof via === "string") return VIA_LABELS[via] ?? via;
  return "Systemet";
}

// Query string for one page: newest first, older than `before`.
export function auditLogPath(actions: readonly string[] | null, before: string | null): string {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  for (const action of actions ?? []) params.append("action", action);
  if (before) params.set("before", before);
  return `/audit-log?${params.toString()}`;
}
