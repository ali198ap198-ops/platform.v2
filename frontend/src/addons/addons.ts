// The optional add-ons (Tillägg): their addresses, who sees what and how
// what they answer is written. Pure, so tests/addons.test.ts can check it.
// The backend (app/workshop/addons) checks every request by itself.

import { can, type UserRole } from "../shared/roles.ts";

export const ADDONS_PATH = "/tillagg";

export type AddonKey = "basis_control" | "field" | "machine" | "articles" | "board" | "kits" | "quotes" | "identify";
export type Addon = { key: AddonKey; title: string; description: string; enabled: boolean };

const worker = (role: UserRole) => can(role, "work_on_jobs");
const editor = (role: UserRole) => can(role, "work_on_jobs") || can(role, "manage_work_orders");
const everyone = () => true;

export type Section = { slug: string; addon: AddonKey; label: string; hint: string; allowed: (role: UserRole) => boolean };

/** What an add-on has for one work order: /tillagg/order/<id>/<slug>. */
export const ORDER_SECTIONS: readonly Section[] = [
  { slug: "registrera", addon: "field", label: "Registrera", hint: "Ta material till ordern, även med rösten och utan täckning", allowed: worker },
  { slug: "uttag", addon: "field", label: "Uttag och returer", hint: "Varifrån varje del togs, och retur mot rätt uttag", allowed: everyone },
  { slug: "fragor", addon: "basis_control", label: "Materialkontroll", hint: "Inte levererat, uttaget men inte med, eller nämnt i texten", allowed: editor },
  { slug: "underlag", addon: "basis_control", label: "Kontroll av underlag", hint: "Det som användes jämfört med underlag och faktura", allowed: (role) => can(role, "invoice") },
  { slug: "paket", addon: "kits", label: "Servicepaket", hint: "Planera ett helt paket på ordern", allowed: everyone },
  { slug: "betalare", addon: "machine", label: "Betalare och garanti", hint: "Vem som betalar vad, och garantiärenden", allowed: (role) => can(role, "view_prices") },
  { slug: "offert", addon: "quotes", label: "Offert", hint: "Versioner, kundens godkännande och jämförelse", allowed: (role) => can(role, "view_prices") },
];

/** The pages that are not about one work order: /tillagg/<slug>. */
export const PAGES: readonly Section[] = [
  { slug: "underlag", addon: "basis_control", label: "Kontroll av underlag", hint: "Ordrar där underlaget inte stämmer med det som användes", allowed: (role) => can(role, "invoice") },
  { slug: "fragor", addon: "basis_control", label: "Frågor till teknikern", hint: "Kontrollera om material användes", allowed: editor },
  { slug: "sandningar", addon: "field", label: "På väg mellan lagerplatser", hint: "Skickat, på väg och mottaget", allowed: everyone },
  { slug: "maskin", addon: "machine", label: "Maskinens historik", hint: "Jobb, uttag, returer, foton och kvitton på en tidslinje", allowed: everyone },
  { slug: "garanti", addon: "machine", label: "Garantiärenden", hint: "Yrkat, godkänt, ersatt och kvar", allowed: (role) => can(role, "view_prices") },
  { slug: "artiklar", addon: "articles", label: "Artikelnummer", hint: "Gamla nummer, leverantörens nummer och andra stavningar", allowed: everyone },
  { slug: "differenser", addon: "articles", label: "Återkommande lagerdifferenser", hint: "Artiklar som rättats flera gånger, och ny räkning", allowed: (role) => can(role, "count_stock") },
  { slug: "planering", addon: "board", label: "Planeringstavla", hint: "Hinder, tidigaste start och nästa steg för varje order", allowed: everyone },
  { slug: "servicepaket", addon: "kits", label: "Servicepaket", hint: "Paket per modell, serienummer och intervall", allowed: everyone },
  { slug: "okanda", addon: "identify", label: "Okända delar", hint: "Foto av en etikett eller lös del", allowed: everyone },
];

export function addonPath(slug: string, id?: string): string {
  return id ? `${ADDONS_PATH}/${slug}/${encodeURIComponent(id)}` : `${ADDONS_PATH}/${slug}`;
}

export function orderAddonPath(orderId: string, slug?: string): string {
  return `${ADDONS_PATH}/order/${encodeURIComponent(orderId)}${slug ? `/${slug}` : ""}`;
}

export function visible(sections: readonly Section[], role: UserRole, addons: readonly Addon[]): Section[] {
  const on = new Set(addons.filter((each) => each.enabled).map((each) => each.key));
  return sections.filter((section) => on.has(section.addon) && section.allowed(role));
}

export function mayTurnOn(role: UserRole): boolean {
  return can(role, "manage_company");
}

/** Where the menu's "Tillägg" goes: straight to the order that is open,
 * otherwise to the list. */
export function menuPath(pathname: string): string {
  const order = /^\/(?:jobb|arbetsordrar)\/([0-9a-f-]{36})$/.exec(pathname);
  return order?.[1] ? orderAddonPath(order[1]) : ADDONS_PATH;
}

/** "12.5", "l" -> "12,5 l". The backend sends quantities as text. */
export function amountText(value: string | number | null | undefined, unit = ""): string {
  if (value === null || value === undefined || value === "") return "–";
  return `${String(value).replace(".", ",")}${unit ? ` ${unit}` : ""}`;
}

/** What a person typed as a number for the backend, or null. */
export function typedNumber(text: string, decimals = 3): string | null {
  const cleaned = text.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(cleaned) || (cleaned.split(".")[1] ?? "").length > decimals) return null;
  return Number(cleaned) > 0 ? cleaned : null;
}

export const DECISION_TEXT: Record<string, string> = {
  supplement: "Kompletterat",
  included: "Markerat som inkluderat",
  rejected: "Ska inte debiteras",
};

export const ANSWERS: readonly { value: string; label: string }[] = [
  { value: "used", label: "Ja, det användes" },
  { value: "not_used", label: "Nej, det användes inte" },
  { value: "customer_supplied", label: "Kunden hade eget material" },
  { value: "other_order", label: "Det hör till en annan order" },
  { value: "unsure", label: "Jag vet inte" },
];

export const PAYER_TEXT: Record<string, string> = { customer: "Kund", warranty: "Garanti", agreement: "Serviceavtal", internal: "Internt" };
export const SCOPE_TEXT: Record<string, string> = { labor: "Arbete", external: "Externa tjänster", travel: "Resor", material: "Material" };
export const CLAIM_TEXT: Record<string, string> = {
  draft: "Inte skickat", sent: "Skickat", approved: "Godkänt", partly_approved: "Delvis godkänt", rejected: "Avslaget", closed: "Stängt",
};
export const SHIPMENT_TEXT: Record<string, string> = { sent: "På väg", partly_received: "Delvis mottagen", received: "Mottagen", cancelled: "Återtagen" };
export const QUOTE_TEXT: Record<string, string> = {
  draft: "Utkast", sent: "Väntar på kunden", approved: "Godkänd", rejected: "Nej från kunden", superseded: "Ersatt av ny version",
};
export const EVENT_KINDS: readonly { kind: string; label: string }[] = [
  { kind: "job", label: "Jobb" }, { kind: "withdrawal", label: "Uttag" }, { kind: "return", label: "Returer" },
  { kind: "warranty", label: "Garanti" }, { kind: "document", label: "Foton" }, { kind: "receipt", label: "Kvitton" },
  { kind: "question", label: "Frågor" },
];

// -------------------------
// The draft of a registration
// -------------------------

/** A row somebody has begun, kept on this device until it is saved or
 * thrown away. It remembers the order it was begun on. */
export type FieldDraft = { orderId: string; orderNumber: string; partId: string; quantity: string; locationId: string };

type Keep = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const draftKey = (userId: string) => `faltkoll.addon-draft.${userId}`;

export function readDraft(storage: Keep | undefined, userId: string): FieldDraft | null {
  try {
    const found = JSON.parse(storage?.getItem(draftKey(userId)) ?? "null") as Partial<FieldDraft> | null;
    return found && typeof found.orderId === "string" && typeof found.partId === "string"
      ? { orderId: found.orderId, orderNumber: found.orderNumber ?? "", partId: found.partId, quantity: found.quantity ?? "", locationId: found.locationId ?? "" }
      : null;
  } catch {
    return null;
  }
}

export function saveDraft(storage: Keep | undefined, userId: string, draft: FieldDraft | null): void {
  try {
    if (draft) storage?.setItem(draftKey(userId), JSON.stringify(draft));
    else storage?.removeItem(draftKey(userId));
  } catch {
    // No storage: the draft lives as long as the page.
  }
}

// -------------------------
// The planning board
// -------------------------

export type Obstacle = { kind: string; text: string; ready: string | null; unknown: boolean; href: string; action: string };
export type BoardJob = {
  id: string; order_number: string; status: string; description: string | null; priority: string; planned_date: string | null;
  assigned_to: string | null; machine_number: string | null; model: string | null; registration_number: string | null;
  serial_number: string | null; customer_name: string | null; obstacles: Obstacle[]; actions: { text: string; href: string }[];
  earliest_start: string | null; missing_facts: string[]; risk: "late" | "risk" | null;
};
export type Board = { today: string; tomorrow: string; jobs: BoardJob[]; technicians: { id: string; name: string }[] };

export type Column = { key: string; title: string; date: string | null; drop: boolean };

/** The columns of the board; a job dropped on one with `drop` gets its day. */
export function boardColumns(board: Pick<Board, "today" | "tomorrow">): Column[] {
  return [
    { key: "late", title: "Försenade", date: null, drop: false },
    { key: "today", title: "Idag", date: board.today, drop: true },
    { key: "tomorrow", title: "I morgon", date: board.tomorrow, drop: true },
    { key: "later", title: "Senare", date: null, drop: false },
    { key: "none", title: "Utan datum", date: null, drop: true },
  ];
}

export function columnOf(job: Pick<BoardJob, "planned_date">, board: Pick<Board, "today" | "tomorrow">): string {
  if (!job.planned_date) return "none";
  if (job.planned_date < board.today) return "late";
  if (job.planned_date === board.today) return "today";
  return job.planned_date === board.tomorrow ? "tomorrow" : "later";
}

const squash = (text: string) => text.toLowerCase().replace(/[\s./-]/g, "");

/** Search on the order, the customer and the machine, its serial number
 * too. `tomorrow`: only the jobs that risk being late tomorrow. */
export function boardJobs(board: Board, search: string, tomorrow: boolean): BoardJob[] {
  const wanted = squash(search);
  return board.jobs.filter(
    (job) =>
      (!tomorrow || (job.planned_date === board.tomorrow && job.risk !== null)) &&
      (!wanted ||
        [job.order_number, job.description, job.customer_name, job.machine_number, job.model, job.registration_number, job.serial_number].some(
          (each) => each && squash(each).includes(wanted),
        )),
  );
}
