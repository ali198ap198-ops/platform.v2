// The business assistant (backend/app/services/assistant), over the demo's
// data. The demo has no language model, so it answers as the backend does
// with AI_PROVIDER=none: the facts and their links, in rule-based mode.
// Proposals are saved as pending and change nothing until the user
// presses "Godkänn och utför".

import { can } from "../shared/roles.ts";
import {
  Fail,
  forbidden,
  newId,
  nowIso,
  record,
  today,
  type Actor,
  type Body,
  type Location,
  type Machine,
  type Part,
  type State,
  type WorkOrder,
} from "./core.ts";
import { createCount } from "./counts.ts";
import {
  billableHours,
  checkMayWorkOn,
  createOrder,
  elapsedSeconds,
  companyPrices,
  machineHistory,
  orderRate,
  pricedOrder,
  updateOrder,
} from "./orders.ts";

const CLOSED = ["completed", "invoiced"];
const EXPIRY_DAYS = 30;
const LIST_LIMIT = 8;
const MAX_ITEMS = 6;
const LIFETIME_MS = 24 * 60 * 60 * 1000;
const OFFICE_ONLY = "Den uppgiften finns bara för kontoret och administratören.";
const RULES_MODE = "Regelbaserat läge: svaret är nyckeltalen och länkarna, utan språkmodell.";
const STATUS_TEXT: Record<string, string> = {
  open: "ej påbörjad", in_progress: "pågår", paused: "pausad", completed: "klar att fakturera", invoiced: "fakturerad",
};

// --- Facts and sources (facts.py) ---

type Source = { kind: string; id: string; label: string };
type Result = { tool: string; title: string; facts: string[]; sources: Source[] };

function route(kind: string, id: string, actor: Actor): string | null {
  const inField = can(actor.role, "work_on_jobs") && !can(actor.role, "manage_work_orders");
  if (kind === "work_order") return inField ? `/jobb/${id}` : `/arbetsordrar/${id}`;
  if (kind === "part") return `/lager/artiklar?artikel=${id}`;
  if (kind === "stock_count") return `/lager/inventering?inventering=${id}`;
  if (kind === "reconciliation") return "/lager/avstamning";
  if (kind === "machine" || kind === "customer") return inField ? null : "/kunder";
  if (kind === "document") return can(actor.role, "manage_knowledge") ? "/dokumentation" : null;
  return null;
}

const sourceDict = (source: Source, actor: Actor) => ({ ...source, route: route(source.kind, source.id, actor) });

function result(tool: string, title: string): Result {
  return { tool, title, facts: [], sources: [] };
}

function add(target: Result, fact: string, ...sources: Source[]) {
  target.facts.push(fact);
  for (const source of sources) {
    if (!target.sources.some((each) => each.kind === source.kind && each.id === source.id && each.label === source.label)) {
      target.sources.push(source);
    }
  }
}

const asText = (target: Result) => [`## ${target.title}`, ...target.facts.map((fact) => `- ${fact}`)].join("\n");

/** 12450.5 -> "12 450,50 kr". */
export function kronor(value: number): string {
  const [whole = "0", cents = "00"] = (Math.round(value * 100) / 100).toFixed(2).split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  return `${sign}${whole.replace("-", "").replace(/\B(?=(\d{3})+$)/g, " ")},${cents} kr`;
}

/** 2.5 -> "2,5", 3 -> "3". */
export function num(value: number): string {
  return String(Math.round(value * 1000) / 1000).replace(".", ",");
}

/** anna.berg@x.se -> "Anna Berg". */
export function person(email: string | null | undefined): string {
  if (!email) return "Ingen";
  const words = (email.split("@")[0] ?? "").split(/[._-]+/).filter(Boolean);
  if (!words.length || !words.every((word) => /^\p{L}+$/u.test(word))) return email;
  return words.map((word) => word[0]?.toUpperCase() + word.slice(1).toLowerCase()).join(" ");
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// --- Tools (tools.py) ---

const plansWork = (actor: Actor) => can(actor.role, "manage_work_orders");
const seesFinance = (actor: Actor) => can(actor.role, "invoice");
const seesAllVans = (actor: Actor) => plansWork(actor) || can(actor.role, "manage_parts");

function orderSource(order: WorkOrder): Source {
  let label = `Order ${order.order_number}`;
  if (order.description) label += ` – ${order.description.slice(0, 40)}`;
  return { kind: "work_order", id: order.id, label };
}

const partSource = (part: Part): Source => ({ kind: "part", id: part.id, label: `${part.article_number} ${part.name}` });

const byPlan = (a: WorkOrder, b: WorkOrder) =>
  (a.planned_date === null ? 1 : 0) - (b.planned_date === null ? 1 : 0) ||
  (a.planned_date ?? "").localeCompare(b.planned_date ?? "") ||
  a.order_number.localeCompare(b.order_number);

function openOrders(state: State, actor: Actor): WorkOrder[] {
  return state.workOrders
    .filter((order) => !CLOSED.includes(order.status) && order.order_number !== "INTERN" && order.order_number !== "GARANTI")
    .filter((order) => plansWork(actor) || order.assigned_to === actor.id || order.assigned_to === null)
    .sort(byPlan);
}

function email(state: State, id: string | null): string | null {
  return state.users.find((user) => user.id === id)?.email ?? null;
}

function workOrders(state: State, actor: Actor): Result {
  const found = result("work_orders", "Arbetsordrar och planering");
  const orders = openOrders(state, actor);
  const day = today();
  let groups: [string, WorkOrder[]][] = [
    ["Ej påbörjade", orders.filter((o) => o.status === "open")],
    ["Pågående eller pausade", orders.filter((o) => o.status === "in_progress" || o.status === "paused")],
    ["Försenade (planerat datum passerat)", orders.filter((o) => o.planned_date !== null && o.planned_date < day)],
    ["Otilldelade", orders.filter((o) => o.assigned_to === null)],
  ];
  if (!plansWork(actor)) groups = [["Dina jobb", orders.filter((o) => o.assigned_to === actor.id)], ...groups];
  for (const [label, list] of groups) {
    const listed = list.slice(0, LIST_LIMIT).map((o) => o.order_number).join(", ");
    add(found, `${label}: ${list.length}` + (list.length ? ` (${listed})` : ""), ...list.slice(0, LIST_LIMIT).map(orderSource));
  }
  if (plansWork(actor)) {
    const load = new Map<string, number>();
    for (const order of orders) if (order.assigned_to) load.set(order.assigned_to, (load.get(order.assigned_to) ?? 0) + 1);
    [...load.entries()]
      .sort((a, b) => b[1] - a[1] || (email(state, a[0]) ?? "").localeCompare(email(state, b[0]) ?? ""))
      .forEach(([userId, count]) => add(found, `Beläggning ${person(email(state, userId))}: ${count} öppna jobb`));
  }
  return found;
}

function billingQueue(state: State, actor: Actor) {
  if (!seesFinance(actor)) throw forbidden(OFFICE_ONLY);
  return state.workOrders
    .filter((order) => order.status === "completed")
    .sort((a, b) => (a.completed_at ?? "~").localeCompare(b.completed_at ?? "~"))
    .map((order) => ({ order, basis: pricedOrder(state, order).basis }));
}

function billing(state: State, actor: Actor): Result {
  const queue = billingQueue(state, actor);
  const found = result("billing", "Fakturering");
  const total = queue.reduce((sum, { basis }) => sum + basis.net_amount, 0);
  add(found, `Klara jobb som väntar på fakturering: ${queue.length}`);
  add(found, `Ofakturerat värde totalt: ${kronor(total)} exkl. moms`);
  const deviations: [WorkOrder, string[]][] = [];
  for (const { order, basis } of queue) {
    add(found, `Order ${order.order_number}: ${kronor(basis.net_amount)} exkl. moms`, orderSource(order));
    const reasons: string[] = [];
    const worked = billableHours(elapsedSeconds(state, order.id));
    if (order.billed_hours !== null && order.billed_hours !== worked) {
      reasons.push(`timmar ändrade från ${num(worked)} till ${num(order.billed_hours)} h`);
    }
    if (basis.unpriced) reasons.push(`${basis.unpriced} rad(er) utan pris`);
    const adjusted = basis.lines.filter((line) => line.price_adjusted).length;
    if (adjusted) reasons.push(`${adjusted} rad(er) med justerat pris`);
    if (reasons.length) deviations.push([order, reasons]);
  }
  for (const [order, reasons] of deviations) {
    add(found, `Avvikelse order ${order.order_number}: ${reasons.join("; ")}`, orderSource(order));
  }
  if (queue.length && !deviations.length) add(found, "Inga avvikande timmar eller priser i kön.");
  return found;
}

const partOf = (state: State, id: string) => state.parts.find((part) => part.id === id);
const locationOf = (state: State, id: string) => state.locations.find((location) => location.id === id);

function negativeBalances(state: State): [Part, Location, number][] {
  return state.balances
    .filter((balance) => balance.quantity < 0)
    .map((balance) => [partOf(state, balance.part_id), locationOf(state, balance.location_id), balance.quantity] as const)
    .filter((row): row is [Part, Location, number] => Boolean(row[0] && row[1]))
    .sort((a, b) => a[2] - b[2] || a[0].article_number.localeCompare(b[0].article_number));
}

function totalOf(state: State, partId: string): number {
  return state.balances.filter((balance) => balance.part_id === partId).reduce((sum, balance) => sum + balance.quantity, 0);
}

function belowMinimum(state: State): [Part, number][] {
  return state.parts
    .filter((part) => part.min_level !== null && totalOf(state, part.id) < (part.min_level as number))
    .sort((a, b) => a.article_number.localeCompare(b.article_number))
    .map((part) => [part, totalOf(state, part.id)]);
}

function expiringLots(state: State) {
  const limit = today(EXPIRY_DAYS);
  return state.lots
    .filter((lot) => lot.best_before !== null && lot.best_before <= limit)
    .map((lot) => ({
      part: partOf(state, lot.part_id),
      lot,
      quantity: state.lotBalances.filter((each) => each.lot_id === lot.id).reduce((sum, each) => sum + each.quantity, 0),
    }))
    .filter((row): row is { part: Part; lot: typeof row.lot; quantity: number } => Boolean(row.part) && row.quantity > 0)
    .sort((a, b) => (a.lot.best_before ?? "").localeCompare(b.lot.best_before ?? ""));
}

const countsToReview = (state: State) =>
  state.counts.filter((count) => count.status === "review").sort((a, b) => (a.submitted_at ?? "").localeCompare(b.submitted_at ?? ""));

const pendingReconciliations = (state: State) =>
  state.reconciliations.filter((each) => each.status === "pending").sort((a, b) => a.created_at.localeCompare(b.created_at));

const vanOf = (state: State, actor: Actor) =>
  state.locations.find((location) => location.technician_id === actor.id && location.archived_at === null);

function vanShortages(state: State, van: Location): [Part, number][] {
  return state.balances
    .filter((balance) => balance.location_id === van.id && (balance.quantity <= 0 || balance.needs_count))
    .map((balance) => [partOf(state, balance.part_id), balance.quantity] as const)
    .filter((row): row is [Part, number] => Boolean(row[0]))
    .sort((a, b) => a[0].article_number.localeCompare(b[0].article_number));
}

function stock(state: State, actor: Actor): Result {
  const found = result("stock", "Lager och servicebilar");
  const negative = negativeBalances(state);
  add(found, `Saldon som är negativa: ${negative.length}`);
  for (const [part, location, quantity] of negative.slice(0, LIST_LIMIT)) {
    add(found, `${part.article_number} ${part.name}: ${num(quantity)} ${part.unit} på ${location.name}`, partSource(part));
  }
  const low = belowMinimum(state);
  add(found, `Artiklar under miniminivå: ${low.length}`);
  for (const [part, quantity] of low.slice(0, LIST_LIMIT)) {
    add(found, `${part.article_number} ${part.name}: ${num(quantity)} av minst ${num(part.min_level ?? 0)} ${part.unit}`, partSource(part));
  }
  const lots = expiringLots(state);
  add(found, `Partier som går ut inom ${EXPIRY_DAYS} dagar: ${lots.length}`);
  for (const { part, lot, quantity } of lots.slice(0, LIST_LIMIT)) {
    add(found, `${part.article_number} ${part.name}, parti ${lot.number}: bäst före ${lot.best_before}, ${num(quantity)} ${part.unit} i lager`,
      partSource(part));
  }
  const counts = state.counts
    .filter((count) => count.status === "counting" || count.status === "review")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  add(found, `Öppna inventeringar: ${counts.length} (varav ${counts.filter((c) => c.status === "review").length} väntar på granskning)`,
    ...counts.slice(0, LIST_LIMIT).map((c) => ({ kind: "stock_count", id: c.id, label: c.name })));
  const pending = pendingReconciliations(state);
  add(found, `Avstämningar som väntar på granskning: ${pending.length}`,
    ...pending.slice(0, LIST_LIMIT).map((r) => ({ kind: "reconciliation", id: r.id, label: "Avstämning" })));
  vans(state, actor, found);
  return found;
}

function vans(state: State, actor: Actor, found: Result) {
  const list = state.locations
    .filter((location) => location.kind === "vehicle" && location.archived_at === null)
    .filter((location) => seesAllVans(actor) || location.technician_id === actor.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!list.length) {
    add(found, seesAllVans(actor) ? "Inga servicebilar registrerade." : "Ingen servicebil registrerad.");
    return;
  }
  const vehicleIds = new Set(state.locations.filter((location) => location.kind === "vehicle").map((location) => location.id));
  const main = (partId: string) =>
    state.balances.filter((b) => b.part_id === partId && !vehicleIds.has(b.location_id)).reduce((sum, b) => sum + b.quantity, 0);
  for (const van of list) {
    const rows = state.balances
      .filter((balance) => balance.location_id === van.id)
      .map((balance) => [partOf(state, balance.part_id), balance.quantity] as const)
      .filter((row): row is [Part, number] => Boolean(row[0]))
      .sort((a, b) => a[1] - b[1] || a[0].article_number.localeCompare(b[0].article_number));
    add(found, `Artiklar i ${van.name}: ${rows.length}`);
    for (const [part, quantity] of rows.slice(0, LIST_LIMIT)) {
      add(found, `${van.name}: ${part.article_number} ${part.name} ${num(quantity)} ${part.unit} (huvudlager ${num(main(part.id))} ${part.unit})`,
        partSource(part));
    }
  }
}

function findMachines(state: State, text: string): Machine[] {
  const lowered = text.toLowerCase();
  return state.machines.filter((machine) => {
    const customer = state.customers.find((each) => each.id === machine.customer_id);
    if (!customer) return false;
    return [machine.machine_number, machine.registration_number, customer.name]
      .some((name) => name && name.length >= 3 && lowered.includes(name.toLowerCase()));
  });
}

function machineCard(state: State, text: string): Result {
  const found = result("machine_history", "Kunder och maskinkort");
  const machines = findMachines(state, text);
  if (!machines.length) {
    add(found, "Ingen maskin eller kund i frågan hittades. Ange MK-nummer, registreringsnummer eller kundnamn.");
    return found;
  }
  for (const machine of machines.slice(0, LIST_LIMIT)) {
    const customer = state.customers.find((each) => each.id === machine.customer_id);
    const machineSrc: Source = { kind: "machine", id: machine.id, label: `${machine.machine_number} ${machine.model}` };
    const customerSrc: Source[] = customer ? [{ kind: "customer", id: customer.id, label: customer.name }] : [];
    add(found, `Maskin ${machine.machine_number} ${machine.model}` + (machine.year ? `, årsmodell ${machine.year}` : "")
      + (customer ? `, kund ${customer.name}` : ""), machineSrc, ...customerSrc);
    if (machine.notes) add(found, `Anteckning på maskinkortet ${machine.machine_number}: ${machine.notes}`, machineSrc);
    for (const order of state.workOrders.filter((o) => o.machine_id === machine.id && !CLOSED.includes(o.status))) {
      add(found, `Öppen order ${order.order_number} (${STATUS_TEXT[order.status]}): ${order.description ?? ""}`, orderSource(order));
    }
    const jobs = machineHistory(state, machine.id, null);
    add(found, `Tidigare jobb på ${machine.machine_number}: ${jobs.length}`);
    for (const job of jobs.slice(0, LIST_LIMIT)) {
      const when = job.completed_at ? job.completed_at.slice(0, 10) : "okänt datum";
      const parts = job.parts.map((p) => `${num(p.quantity)} ${p.unit} ${p.name} (${p.article_number})`).join(", ") || "inga delar";
      add(found, `Order ${job.order_number} ${when}: ${job.text || "ingen text"}. Delar: ${parts}`,
        { kind: "work_order", id: job.work_order_id, label: `Order ${job.order_number}` });
    }
  }
  return found;
}

function manuals(): Result {
  // The demo has no uploaded manuals.
  const found = result("manuals", "Manualer och dokument");
  add(found, "Inget i de uppladdade manualerna matchar frågan.");
  return found;
}

// --- Dagens läge (briefing.py) ---

type Item = { key: string; severity: "high" | "normal" | "info"; title: string; detail: string; question: string; source: Source | null };
const SEVERITY = { high: 0, normal: 1, info: 2 };

function item(key: string, severity: Item["severity"], title: string, detail: string, question: string, source: Source | null = null): Item {
  return { key, severity, title, detail, question, source };
}

function office(state: State, actor: Actor): Item[] {
  const items: Item[] = [];
  const queue = billingQueue(state, actor);
  if (queue.length) {
    const total = queue.reduce((sum, { basis }) => sum + basis.net_amount, 0);
    items.push(item("billing", "high", `${queue.length} jobb väntar på fakturering`, `Totalt ${kronor(total)} exkl. moms.`,
      "Vilka jobb väntar på fakturering?", orderSource(queue[0]!.order)));
  }
  const orders = openOrders(state, actor);
  const late = orders.filter((o) => o.planned_date !== null && o.planned_date < today());
  if (late.length) {
    items.push(item("late", "high", plural(late.length, "försenad order", "försenade ordrar"),
      `Planerat datum har passerat: ${late.slice(0, 5).map((o) => o.order_number).join(", ")}.`,
      "Vilka ordrar är försenade och vem kan ta dem?", orderSource(late[0]!)));
  }
  const unassigned = orders.filter((o) => o.assigned_to === null);
  if (unassigned.length) {
    items.push(item("unassigned", "normal", `${plural(unassigned.length, "order saknar", "ordrar saknar")} tekniker`,
      `${unassigned.slice(0, 5).map((o) => o.order_number).join(", ")}.`,
      "Vilka ordrar är otilldelade och hur ser beläggningen ut?", orderSource(unassigned[0]!)));
  }
  if (can(actor.role, "approve_counts")) {
    const counts = countsToReview(state);
    const singles = pendingReconciliations(state);
    if (counts.length || singles.length) {
      const source: Source = counts[0]
        ? { kind: "stock_count", id: counts[0].id, label: counts[0].name }
        : { kind: "reconciliation", id: singles[0]!.id, label: "Avstämning" };
      items.push(item("review", "normal", "Inventering väntar på granskning",
        `${plural(counts.length, "inventering", "inventeringar")} och ${plural(singles.length, "avstämning", "avstämningar")} att granska.`,
        "Vilka inventeringsavvikelser väntar på granskning?", source));
    }
  }
  return items;
}

function warehouse(state: State): Item[] {
  const items: Item[] = [];
  const negative = negativeBalances(state);
  if (negative.length) {
    const [part, location, quantity] = negative[0]!;
    items.push(item("negative", "high", plural(negative.length, "saldo är negativt", "saldon är negativa"),
      `Kontrollinventera. Störst: ${part.article_number} ${part.name} ${num(quantity)} ${part.unit} på ${location.name}.`,
      "Vilka artiklar har negativt saldo och behöver kontrollinventeras?", partSource(part)));
  }
  const low = belowMinimum(state);
  if (low.length) {
    const [part, quantity] = low[0]!;
    items.push(item("below_min", "normal", `${plural(low.length, "artikel", "artiklar")} under miniminivå`,
      `Till exempel ${part.article_number} ${part.name}: ${num(quantity)} av minst ${num(part.min_level ?? 0)} ${part.unit}.`,
      "Vad behöver beställas?", partSource(part)));
  }
  const lots = expiringLots(state);
  if (lots.length) {
    const { part, lot } = lots[0]!;
    items.push(item("expiring", "normal", plural(lots.length, "parti går", "partier går") + " snart ut",
      `Först: ${part.name}, parti ${lot.number}, bäst före ${lot.best_before}.`, "Vilka partier går snart ut?", partSource(part)));
  }
  return items;
}

function technician(state: State, actor: Actor): Item[] {
  const items: Item[] = [];
  const session = state.sessions.find((each) => each.user_id === actor.id && each.started_at !== null && each.ended_at === null);
  const running = session && state.workOrders.find((order) => order.id === session.work_order_id);
  if (session && running) {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(session.started_at as string)) / 60_000));
    items.push(item("clock", "high", `Klockan går på order ${running.order_number}`,
      `Startad för ${minutes} min sedan. Pausa eller klarmarkera när du är klar.`,
      "Vad återstår på jobbet jag har igång?", orderSource(running)));
  }
  const day = today();
  const mine = state.workOrders
    .filter((o) => o.assigned_to === actor.id && !CLOSED.includes(o.status) && (o.planned_date === null || o.planned_date <= day))
    .sort(byPlan);
  if (mine.length) {
    items.push(item("today", "normal", `${mine.length} jobb för dig idag`,
      `${mine.slice(0, 4).map((o) => `${o.order_number} ${o.description ?? ""}`.trim()).join(", ")}.`,
      "Vad ska jag ta tag i först idag?", orderSource(mine[0]!)));
  }
  const van = vanOf(state, actor);
  if (van) {
    const short = vanShortages(state, van);
    if (short.length) {
      const [part, quantity] = short[0]!;
      items.push(item("van", "normal", `${plural(short.length, "artikel", "artiklar")} slut i ${van.name}`,
        `Till exempel ${part.article_number} ${part.name}: ${num(quantity)} ${part.unit}. Fyll på från lagret.`,
        "Vad saknas i min servicebil?", partSource(part)));
    }
  }
  return items;
}

export function briefing(state: State, actor: Actor) {
  return { ...dagensLage(state, actor), live: snapshot(state, actor) };
}

function dagensLage(state: State, actor: Actor) {
  let items: Item[] = [];
  if (seesFinance(actor)) items.push(...office(state, actor));
  if (can(actor.role, "manage_parts") || can(actor.role, "count_stock")) items.push(...warehouse(state));
  if (can(actor.role, "work_on_jobs")) items.push(...technician(state, actor));
  items.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  if (!items.length) {
    items.push(item("calm", "info", "Inget brådskande just nu", "Inga försenade jobb, negativa saldon eller väntande granskningar.",
      "Vad ska jag ta tag i först idag?"));
  }
  items = items.slice(0, MAX_ITEMS);
  return {
    generated_at: nowIso(),
    items: items.map((each) => ({ ...each, source: each.source ? sourceDict(each.source, actor) : null })),
  };
}

export const status = () => ({ provider: "none", model: null });
export const briefingSummary = () => ({ summary: null, model: null });

// --- Proposals (proposals.py) ---

type Kind = "stock_count" | "work_order" | "work_text";
type Proposal = {
  id: string; user_id: string; kind: Kind; status: "pending" | "executed" | "cancelled"; title: string; summary: string;
  preview: { label: string; value: string }[]; params: Record<string, unknown>; sources: Source[];
  created_at: string; expires_at: string; executed_at: string | null; cancelled_at: string | null; result: Source | null;
};

const REQUIRED = {
  stock_count: ["count_stock"],
  work_order: ["manage_work_orders"],
  work_text: ["work_on_jobs", "manage_work_orders"],
} as const;

const may = (actor: Actor, kind: Kind) => REQUIRED[kind].some((permission) => can(actor.role, permission));

// Kept beside the other tables without changing the state's version.
type WithProposals = State & { assistantProposals?: Proposal[] };
function table(state: State): Proposal[] {
  const extended = state as WithProposals;
  extended.assistantProposals ??= [];
  return extended.assistantProposals;
}

function proposalDict(proposal: Proposal, actor: Actor) {
  return {
    id: proposal.id, kind: proposal.kind, status: proposal.status, title: proposal.title, summary: proposal.summary,
    preview: proposal.preview, sources: proposal.sources.map((source) => sourceDict(source, actor)),
    expires_at: proposal.expires_at, result: proposal.result ? sourceDict(proposal.result, actor) : null,
  };
}

function save(state: State, actor: Actor, kind: Kind, title: string, summary: string, preview: Proposal["preview"],
  params: Record<string, unknown>, sources: Source[]) {
  const created = nowIso();
  const proposal: Proposal = {
    id: newId(), user_id: actor.id, kind, status: "pending", title, summary, preview, params, sources,
    created_at: created, expires_at: new Date(Date.parse(created) + LIFETIME_MS).toISOString(),
    executed_at: null, cancelled_at: null, result: null,
  };
  table(state).push(proposal);
  return proposalDict(proposal, actor);
}

function stockCountForNegative(state: State, actor: Actor) {
  if (!may(actor, "stock_count")) return null;
  const negative = negativeBalances(state);
  if (!negative.length) return null;
  const parts = new Map<string, Part>();
  for (const [part] of negative) if (!parts.has(part.id)) parts.set(part.id, part);
  const name = `Kontroll negativt saldo ${today()}`;
  return save(state, actor, "stock_count", "Skapa riktad kontrollinventering",
    `En inventering av ${parts.size} artiklar med negativt saldo. Lagret räknar dem och den granskas som vanligt.`,
    [
      { label: "Inventering", value: name },
      { label: "Artiklar", value: String(parts.size) },
      ...negative.slice(0, 20).map(([part, location, quantity]) => ({
        label: `${part.article_number} ${part.name}`, value: `${num(quantity)} ${part.unit} på ${location.name}`,
      })),
    ],
    { name, part_ids: [...parts.keys()] },
    [...parts.values()].map(partSource).slice(0, 20));
}

const ASSIGNABLE = ["technician", "warehouse", "customer_admin", "workshop_manager"];

function leastLoadedTechnician(state: State): [string, string, number] | null {
  const load = (id: string) => state.workOrders.filter((o) => o.assigned_to === id && !CLOSED.includes(o.status)).length;
  const users = state.users
    .filter((user) => user.is_active && ASSIGNABLE.includes(user.role))
    .map((user) => ({ user, jobs: load(user.id) }))
    .sort((a, b) => Number(a.user.role !== "technician") - Number(b.user.role !== "technician") || a.jobs - b.jobs
      || a.user.email.localeCompare(b.user.email));
  const first = users[0];
  return first ? [first.user.id, first.user.email, first.jobs] : null;
}

function afterColon(text: string): string | null {
  const at = text.indexOf(":");
  if (at < 0) return null;
  return text.slice(at + 1).trim() || null;
}

function workOrderDraft(state: State, actor: Actor, text: string) {
  if (!may(actor, "work_order")) return null;
  const machines = findMachines(state, text);
  const machine = machines.length === 1 ? machines[0]! : null;
  const description = (afterColon(text) ?? text.trim()).slice(0, 500);
  const priority = /akut|brådsk|snarast|stillastående/i.test(text) ? "urgent" : "normal";
  const tech = leastLoadedTechnician(state);
  const preview: Proposal["preview"] = [];
  const sources: Source[] = [];
  if (machine) {
    const customer = state.customers.find((each) => each.id === machine.customer_id);
    preview.push({ label: "Kund", value: customer?.name ?? "–" });
    preview.push({ label: "Maskin", value: `${machine.machine_number} ${machine.model}` });
    sources.push({ kind: "machine", id: machine.id, label: `${machine.machine_number} ${machine.model}` });
  } else {
    preview.push({ label: "Maskin", value: machines.length
      ? `${machines.length} maskiner matchar, ingen vald` : "Ingen vald (skriv MK-numret i frågan för att koppla en)" });
  }
  preview.push({ label: "Beskrivning", value: description });
  preview.push({ label: "Föreslagen tekniker", value: tech ? `${person(tech[1])} (${tech[2]} öppna jobb)` : "Ingen" });
  preview.push({ label: "Prioritet", value: priority === "urgent" ? "Akut" : "Normal" });
  return save(state, actor, "work_order", "Skapa arbetsorder", "En ny arbetsorder med nästa lediga ordernummer.", preview,
    { machine_id: machine?.id ?? null, description, assigned_to: tech?.[0] ?? null, priority }, sources);
}

const ORDER_NUMBER = /(?:order|ao|arbetsorder|jobb)\s*(?:nr\.?\s*)?#?\s*([A-Za-z0-9-]{3,})/gi;

function findOrder(state: State, text: string): WorkOrder | null {
  const named = [...text.matchAll(ORDER_NUMBER)].map((match) => match[1] ?? "");
  const candidates = named.length ? named : [...text.matchAll(/\b(\d{3,})\b/g)].map((match) => match[1] ?? "");
  for (const candidate of candidates) {
    const order = state.workOrders.find((each) => each.order_number === candidate);
    if (order) return order;
  }
  return null;
}

/** A technician's quick notes as whole sentences, without a model. */
export function tidy(notes: string): string {
  return notes
    .split(/[\n;]+|\s+-\s+|\.\s+/)
    .map((piece) => piece.replace(/^[\s\-•*]+|[\s\-•*]+$/g, ""))
    .filter(Boolean)
    .map((piece) => {
      const sentence = piece[0]!.toUpperCase() + piece.slice(1);
      return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
    })
    .join("\n");
}

function mayWriteText(actor: Actor, order: WorkOrder): boolean {
  if (!may(actor, "work_text") || order.status === "invoiced") return false;
  try {
    checkMayWorkOn(order, actor);
  } catch {
    return false;
  }
  return true;
}

function workTextDraft(state: State, actor: Actor, order: WorkOrder, text: string) {
  return save(state, actor, "work_text", `Uppdatera arbetsbeskrivning på order ${order.order_number}`,
    "Texten ersätter arbetsbeskrivningen som kunden ser på servicerapporten och fakturaunderlaget. Strukturerad utan AI.",
    [
      { label: "Order", value: `${order.order_number} ${order.description ?? ""}`.trim() },
      { label: "Nuvarande text", value: order.work_text || "–" },
      { label: "Ny text", value: text },
    ],
    { work_order_id: order.id, text, based_on: order.work_text },
    [orderSource(order)]);
}

// --- Answering (answer.py), in rule-based mode ---

const TOPICS: [string, RegExp][] = [
  ["billing", /fakturer|faktura|ofakturer|belopp|kronor|\bkr\b|ekonomi|intäkt|avvik.*(tim|pris)/i],
  ["stock", /lager|saldo|negativ|minimi|beställ|inventer|parti|batch|bäst före|utgå|servicebil|\bbil(en)?\b|slut|reservdel/i],
  ["work_orders", /order|jobb|planer|försen|otilldel|tekniker|belägg|idag|först|prioriter|ta tag/i],
  ["machine_history", /\bmk[- ]?\d|maskin|kund|historik|tidigare/i],
  ["manuals", /manual|instruktion|dokument|felkod|hur (gör|byter|monterar|kontrollerar)|moment|åtdragning|specifikation/i],
];
const WANTS_COUNT = /(skapa|gör|lägg upp|förbered|utkast).*(inventer)|kontrollinventer/i;
const WANTS_ORDER = /(skapa|ny|lägg upp|utkast|förbered).*(arbetsorder|order)/i;
const WANTS_TEXT = /servicerapport|arbetsbeskrivning|kundvänlig|snygga till|strukturera|skriv om/i;

export function ask(state: State, actor: Actor, body: Body) {
  const raw = typeof body.question === "string" ? body.question : "";
  if (!raw.length || raw.length > 2000) {
    throw new Fail(422, [{ loc: ["body", "question"], msg: "String should have between 1 and 2000 characters", type: "string_too_short" }]);
  }
  const question = raw.trim();
  const topics = TOPICS.filter(([, pattern]) => pattern.test(question)).map(([topic]) => topic);
  const results: Result[] = [];
  const refused: string[] = [];
  const live = LIVE_STATE.test(question);
  if (live) results.push(...liveResults(state, actor, question));
  for (const topic of topics.length ? topics : ["work_orders"]) {
    // The live state already has the deviations and the machines.
    if (live && topic === "stock") continue;
    if (live && topic === "machine_history" && !findMachines(state, question).length) continue;
    if (topic === "billing") {
      if (!seesFinance(actor)) refused.push(OFFICE_ONLY);
      else results.push(billing(state, actor));
    } else if (topic === "stock") results.push(stock(state, actor));
    else if (topic === "work_orders") results.push(workOrders(state, actor));
    else if (topic === "machine_history") results.push(machineCard(state, question));
    else if (topic === "manuals") results.push(manuals());
  }

  const proposals = [];
  if (WANTS_COUNT.test(question)) proposals.push(stockCountForNegative(state, actor));
  if (WANTS_TEXT.test(question)) {
    const order = findOrder(state, question);
    if (order && mayWriteText(actor, order)) {
      const notes = afterColon(question) ?? order.work_text ?? "";
      if (notes.trim()) proposals.push(workTextDraft(state, actor, order, tidy(notes)));
    }
  } else if (WANTS_ORDER.test(question)) {
    proposals.push(workOrderDraft(state, actor, question));
  }

  const seen = new Set<string>();
  const sources = [];
  for (const each of results) {
    for (const source of each.sources) {
      if (seen.has(`${source.kind}|${source.id}`)) continue;
      seen.add(`${source.kind}|${source.id}`);
      sources.push(sourceDict(source, actor));
    }
  }
  return {
    answer: results.map(asText).join("\n\n") || "Inga fakta hittades.",
    mode: "rules",
    notice: RULES_MODE,
    refused: [...new Set(refused)].sort(),
    facts: results.map((each) => ({ ...each, sources: each.sources.map((source) => sourceDict(source, actor)) })),
    sources,
    proposals: proposals.filter(Boolean),
    model: null,
  };
}

// --- Approving and cancelling ---

function own(state: State, actor: Actor, id: string): Proposal {
  const proposal = table(state).find((each) => each.id === id);
  if (!proposal) throw new Fail(404, "Förslaget finns inte.");
  if (proposal.user_id !== actor.id) throw forbidden("Förslaget gjordes åt en annan användare.");
  return proposal;
}

export function execute(state: State, actor: Actor, id: string) {
  const proposal = own(state, actor, id);
  if (!may(actor, proposal.kind)) throw forbidden("Din roll kan inte utföra den här åtgärden.");
  if (proposal.status === "executed") {
    return { status: "already_executed", message: "Förslaget är redan utfört.", proposal: proposalDict(proposal, actor) };
  }
  if (proposal.status === "cancelled") throw new Fail(409, "Förslaget är avbrutet.");
  if (proposal.expires_at < nowIso()) throw new Fail(409, "Förslaget har gått ut. Be assistenten om ett nytt.");

  const params = proposal.params;
  proposal.status = "executed";
  proposal.executed_at = nowIso();
  record(state, "assistant.proposal_executed", actor.id, "assistant_proposal", proposal.id,
    { kind: proposal.kind, title: proposal.title, params });

  let message: string;
  if (proposal.kind === "stock_count") {
    const count = createCount(state, actor.id, { name: params.name, kind: "full", part_ids: params.part_ids });
    proposal.result = { kind: "stock_count", id: count.id, label: count.name };
    message = `Inventeringen "${count.name}" är skapad.`;
  } else if (proposal.kind === "work_order") {
    const order = createOrder(state, {
      description: params.description, machine_id: params.machine_id, assigned_to: params.assigned_to, priority: params.priority,
    }) as { id: string };
    const created = state.workOrders.find((each) => each.id === order.id)!;
    proposal.result = orderSource(created);
    message = `Arbetsorder ${created.order_number} är skapad.`;
  } else {
    updateOrder(state, actor, String(params.work_order_id), { work_text: params.text, work_text_based_on: params.based_on });
    const order = state.workOrders.find((each) => each.id === params.work_order_id)!;
    proposal.result = orderSource(order);
    message = `Arbetsbeskrivningen på order ${order.order_number} är uppdaterad.`;
  }
  return { status: "executed", message, proposal: proposalDict(proposal, actor) };
}

export function cancel(state: State, actor: Actor, id: string) {
  const proposal = own(state, actor, id);
  if (proposal.status === "executed") throw new Fail(409, "Förslaget är redan utfört.");
  if (proposal.status === "pending") {
    proposal.status = "cancelled";
    proposal.cancelled_at = nowIso();
  }
  return proposalDict(proposal, actor);
}

// --- The live state (backend/app/services/assistant_ops.py) ---

const LIVE_STATE = /avvik|företagets saldo|\berp\b|byt(a|as)? ut|bytas|utbyte|hämta in|inhämt|kritisk|först idag|ta tag i först|dagens läge/i;
const WINDOW_MS = 365 * 86_400_000;
const REPLACE_JOBS = 5, REPLACE_HOURS = 40, WATCH_JOBS = 3, WATCH_HOURS = 15, STANDARD_HOURS = 3;
const STANDARD_TEXT = "schablon 3 h (ingen jobbhistorik finns)";
type MachineStatus = "ok" | "bevaka" | "byt_snart";
const MACHINE_STATUS: Record<MachineStatus, string> = { ok: "OK", bevaka: "Bevaka", byt_snart: "Byt snart" };
const STATUS_RANK: Record<MachineStatus, number> = { byt_snart: 0, bevaka: 1, ok: 2 };
const ERP_MISSING = "Inget företagssaldo från ERP finns ännu: Pyramid-importen tar artiklar och priser men "
  + "inga saldon. Avvikelserna nedan jämför därför systemets saldo med senast räknade saldo.";

const hoursOf = (seconds: number) => Math.round(seconds / 360) / 10;

function erpStatus(state: State) {
  const last = state.runs
    .filter((run) => run.direction === "import" && run.entity === "parts" && run.status === "succeeded" && !run.dry_run)
    .map((run) => run.created_at).sort().pop() ?? null;
  return { available: false, last_parts_import: last, note: ERP_MISSING };
}

function countDiffs(state: State) {
  return state.reconciliations
    .filter((each) => each.status === "pending")
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((each) => {
      const part = partOf(state, each.part_id);
      const location = locationOf(state, each.location_id);
      const system = state.balances.find((b) => b.part_id === each.part_id && b.location_id === each.location_id)?.quantity ?? 0;
      return { part, location, counted: each.actual_quantity, system, diff: Math.round((each.actual_quantity - system) * 1000) / 1000 };
    })
    .filter((row): row is { part: Part; location: Location; counted: number; system: number; diff: number } =>
      Boolean(row.part && row.location) && row.diff !== 0);
}

function orderShortages(state: State): [Part, WorkOrder, number][] {
  const sums = new Map<string, number>();
  for (const each of state.withdrawals) {
    if (each.shortfall <= 0) continue;
    const key = `${each.part_id}|${each.work_order_id}`;
    sums.set(key, (sums.get(key) ?? 0) + each.shortfall);
  }
  return [...sums.entries()]
    .map(([key, shortfall]) => {
      const [partId = "", orderId = ""] = key.split("|");
      return [partOf(state, partId), state.workOrders.find((o) => o.id === orderId), shortfall] as const;
    })
    .filter((row): row is [Part, WorkOrder, number] => Boolean(row[0] && row[1]) && !CLOSED.includes(row[1]!.status))
    .sort((a, b) => a[1].order_number.localeCompare(b[1].order_number) || a[0].article_number.localeCompare(b[0].article_number));
}

function stockDeviations(state: State, actor: Actor) {
  const negative = negativeBalances(state);
  const low = belowMinimum(state);
  const counted = countDiffs(state);
  const short = orderShortages(state);
  const items: { kind: string; text: string; source: Source }[] = [];
  for (const [part, location, quantity] of negative) {
    items.push({ kind: "negative", text: `${part.article_number} ${part.name}: ${num(quantity)} ${part.unit} på ${location.name} (negativt saldo)`, source: partSource(part) });
  }
  for (const each of counted) {
    const sign = each.diff > 0 ? "+" : "";
    let text = `${each.part.article_number} ${each.part.name} på ${each.location.name}: räknat ${num(each.counted)}, `
      + `systemet ${num(each.system)} (${sign}${num(each.diff)} ${each.part.unit})`;
    if (seesFinance(actor)) text += `, värde ${kronor(each.diff * (each.part.purchase_price ?? each.part.unit_price))}`;
    items.push({ kind: "count", text, source: partSource(each.part) });
  }
  for (const [part, order, shortfall] of short) {
    items.push({ kind: "order_shortage", text: `${part.article_number} ${part.name}: ${num(shortfall)} ${part.unit} saknades vid uttag till öppen order ${order.order_number}`, source: orderSource(order) });
  }
  for (const [part, quantity] of low) {
    items.push({ kind: "below_min", text: `${part.article_number} ${part.name}: ${num(quantity)} av minst ${num(part.min_level ?? 0)} ${part.unit}`, source: partSource(part) });
  }
  return {
    erp: erpStatus(state),
    counts: { negative: negative.length, below_min: low.length, count_diffs: counted.length, order_shortages: short.length, erp_diffs: 0 },
    total: negative.length + low.length + counted.length + short.length,
    items,
  };
}

export function classify(jobs: number, hours: number): [MachineStatus, string] {
  const basis = `${jobs} jobb och ${num(hours)} h senaste 12 mån`;
  if (jobs >= REPLACE_JOBS || hours >= REPLACE_HOURS) return ["byt_snart", `${basis}: över gränsen ${REPLACE_JOBS} jobb eller ${REPLACE_HOURS} h.`];
  if (jobs >= WATCH_JOBS || hours >= WATCH_HOURS) return ["bevaka", `${basis}: över gränsen ${WATCH_JOBS} jobb eller ${WATCH_HOURS} h.`];
  return ["ok", `${basis}.`];
}

function orderSeconds(state: State): Map<string, number> {
  const seconds = new Map<string, number>();
  for (const session of state.sessions) {
    if (session.ended_at === null) continue;
    seconds.set(session.work_order_id, (seconds.get(session.work_order_id) ?? 0) + session.seconds);
  }
  return seconds;
}

function pickupEstimate(machine: Machine, orders: WorkOrder[], seconds: Map<string, number>, modelOrders: WorkOrder[]) {
  for (const [basis, group] of [["maskin", orders], ["modell", modelOrders]] as const) {
    const done = group.filter((o) => CLOSED.includes(o.status)).map((o) => seconds.get(o.id) ?? 0).filter((each) => each > 0);
    if (done.length) {
      const hours = hoursOf(Math.floor(done.reduce((a, b) => a + b, 0) / done.length));
      const label = basis === "maskin" ? `maskinens ${done.length} jobb` : `${done.length} jobb på ${machine.model}`;
      return { hours, basis, text: `cirka ${num(hours)} h (snitt av ${label})` };
    }
  }
  return { hours: STANDARD_HOURS, basis: "schablon" as const, text: STANDARD_TEXT };
}

function replacementInStock(state: State, machine: Machine) {
  const words = [machine.model, machine.machine_number].filter((word) => word && word.length >= 3).map((word) => word.toLowerCase());
  if (!words.length) return [];
  return state.parts
    .filter((part) => words.some((word) => part.name.toLowerCase().includes(word) || (part.description ?? "").toLowerCase().includes(word)))
    .map((part) => ({ part, quantity: totalOf(state, part.id) }))
    .filter((row) => row.quantity > 0)
    .sort((a, b) => a.part.article_number.localeCompare(b.part.article_number))
    .slice(0, 3);
}

type FleetEntry = {
  machine: Machine; id: string; label: string; status: MachineStatus; reason: string; jobs_12m: number; hours_12m: number;
  open_orders: number; pickup: ReturnType<typeof pickupEstimate>;
  in_stock: { article_number: string; name: string; quantity: number; unit: string }[]; cost_12m?: number;
};

function fleetOf(state: State, actor: Actor): FleetEntry[] {
  const all = state.machines.filter((machine) => machine.archived_at === null);
  const seconds = orderSeconds(state);
  const perMachine = new Map<string, WorkOrder[]>();
  for (const order of state.workOrders) {
    if (order.machine_id) perMachine.set(order.machine_id, [...(perMachine.get(order.machine_id) ?? []), order]);
  }
  const perModel = new Map<string, WorkOrder[]>();
  for (const machine of all) {
    const key = machine.model.toLowerCase();
    perModel.set(key, [...(perModel.get(key) ?? []), ...(perMachine.get(machine.id) ?? [])]);
  }
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const finance = seesFinance(actor);
  const prices = companyPrices(state);
  const result: FleetEntry[] = all.map((machine) => {
    const orders = perMachine.get(machine.id) ?? [];
    const recent = orders.filter((o) => o.created_at >= since);
    const hours = hoursOf(recent.reduce((sum, o) => sum + (seconds.get(o.id) ?? 0), 0));
    const [status, reason] = classify(recent.length, hours);
    const entry: FleetEntry = {
      machine, id: machine.id, label: `${machine.machine_number} ${machine.model}`, status, reason,
      jobs_12m: recent.length, hours_12m: hours, open_orders: orders.filter((o) => !CLOSED.includes(o.status)).length,
      pickup: pickupEstimate(machine, orders, seconds, perModel.get(machine.model.toLowerCase()) ?? []), in_stock: [],
    };
    if (finance) {
      const customer = state.customers.find((c) => c.id === machine.customer_id) ?? null;
      entry.cost_12m = recent.reduce((sum, o) => {
        const worked = seconds.get(o.id) ?? 0;
        return worked > 0 ? sum + billableHours(worked) * orderRate(o, customer, prices)[0] : sum;
      }, 0);
    }
    return entry;
  });
  result.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.jobs_12m - a.jobs_12m || b.hours_12m - a.hours_12m
    || a.label.localeCompare(b.label));
  for (const entry of result) {
    if (entry.status === "ok") continue;
    entry.in_stock = replacementInStock(state, entry.machine).map(({ part, quantity }) => ({
      article_number: part.article_number, name: part.name, quantity, unit: part.unit,
    }));
  }
  return result;
}

function machineLine(entry: FleetEntry, finance: boolean): string {
  let line = `${entry.label}: ${MACHINE_STATUS[entry.status]}. ${entry.reason}`;
  if (finance && entry.cost_12m !== undefined) line += ` Arbetskostnad 12 mån: ${kronor(entry.cost_12m)}.`;
  line += ` Inhämtning/åtgärd: ${entry.pickup.text}.`;
  if (entry.status !== "ok") {
    line += entry.in_stock.length
      ? ` I eget lager nu: ${entry.in_stock.map((s) => `${s.article_number} ${s.name} ${num(s.quantity)} ${s.unit}`).join(", ")}.`
      : " Ingen ersättningsdel/maskin för modellen finns i eget lager.";
  }
  return line;
}

type LivePoint = { key: string; severity: "high" | "normal" | "info"; title: string; detail: string; question: string };

function todayPoints(state: State, actor: Actor, stockState: ReturnType<typeof stockDeviations>, fleet: FleetEntry[]): LivePoint[] {
  const points: LivePoint[] = [];
  const orders = openOrders(state, actor);
  const urgent = orders.filter((o) => o.priority === "urgent" || o.priority === "high");
  if (urgent.length) {
    points.push({ key: "urgent", severity: "high", title: `${urgent.length} akuta/högprioriterade ordrar öppna`,
      detail: `${urgent.slice(0, 4).map((o) => `${o.order_number} ${o.description ?? ""}`.trim()).join(", ")}.`,
      question: "Vad ska jag ta tag i först idag?" });
  }
  const late = orders.filter((o) => o.planned_date !== null && o.planned_date < today());
  if (late.length) {
    points.push({ key: "late", severity: "high", title: `${late.length} försenade ordrar`,
      detail: `${late.slice(0, 5).map((o) => o.order_number).join(", ")}.`, question: "Vilka ordrar är försenade eller otilldelade?" });
  }
  if (stockState.total) {
    const c = stockState.counts;
    points.push({ key: "stock", severity: c.negative || c.order_shortages ? "high" : "normal", title: `${stockState.total} lageravvikelser`,
      detail: `${c.negative} negativa saldon, ${c.count_diffs} räkneavvikelser, ${c.order_shortages} brister mot öppna ordrar, ${c.below_min} under miniminivå.`,
      question: "Vilka lageravvikelser har vi mot företagets saldo just nu?" });
  }
  const replace = fleet.filter((m) => m.status === "byt_snart");
  if (replace.length) {
    points.push({ key: "machines", severity: "normal", title: `${replace.length} maskiner bör bytas snart`,
      detail: `${replace.slice(0, 4).map((m) => m.label).join(", ")}.`, question: "Vilka maskiner bör bytas ut snart?" });
  }
  if (seesFinance(actor)) {
    const queue = billingQueue(state, actor);
    if (queue.length) {
      const total = queue.reduce((sum, { basis }) => sum + basis.net_amount, 0);
      points.push({ key: "billing", severity: "normal", title: `${queue.length} ofakturerade jobb`,
        detail: `Totalt ${kronor(total)} exkl. moms väntar på fakturering.`, question: "Vilka jobb väntar på fakturering?" });
    }
  }
  points.sort((a, b) => (a.severity === "high" ? 0 : 1) - (b.severity === "high" ? 0 : 1));
  if (!points.length) {
    points.push({ key: "calm", severity: "info", title: "Inget brådskande just nu",
      detail: "Inga akuta ordrar, lageravvikelser eller maskiner nära byte.", question: "Vad ska jag ta tag i först idag?" });
  }
  return points.slice(0, 5);
}

function snapshot(state: State, actor: Actor) {
  const stockState = stockDeviations(state, actor);
  const fleet = fleetOf(state, actor);
  const finance = seesFinance(actor);
  const counts = { ok: 0, bevaka: 0, byt_snart: 0 };
  for (const entry of fleet) counts[entry.status] += 1;
  return {
    generated_at: nowIso(),
    today: todayPoints(state, actor, stockState, fleet),
    stock: {
      erp: stockState.erp, counts: stockState.counts, total: stockState.total,
      items: stockState.items.slice(0, LIST_LIMIT).map((each) => ({ ...each, source: sourceDict(each.source, actor) })),
    },
    machines: {
      counts,
      items: fleet.filter((m) => m.status !== "ok").slice(0, LIST_LIMIT).map(({ machine: _machine, cost_12m, ...rest }) =>
        (finance ? { ...rest, cost_12m } : rest)),
    },
    sees_prices: finance,
  };
}

function liveResults(state: State, actor: Actor, question: string): Result[] {
  const text = question.toLowerCase();
  const topics = new Set<string>();
  if (["lager", "saldo", "avvik", "erp", "pyramid", "brist", "inventer"].some((w) => text.includes(w))) topics.add("stock");
  if (["maskin", "byt", "utbyte", "hämta in", "inhämt", "kritisk"].some((w) => text.includes(w))) topics.add("machines");
  if (["först", "idag", "dag", "prioriter", "läge", "ta tag"].some((w) => text.includes(w))) topics.add("today");
  if (!topics.size) ["today", "stock", "machines"].forEach((topic) => topics.add(topic));
  const stockState = stockDeviations(state, actor);
  const fleet = fleetOf(state, actor);
  const results: Result[] = [];
  if (topics.has("today")) {
    const today_ = result("today", "Dagens viktigaste punkter");
    todayPoints(state, actor, stockState, fleet).forEach((point, index) => add(today_, `${index + 1}. ${point.title}: ${point.detail}`));
    results.push(today_);
  }
  if (topics.has("stock")) {
    const found = result("stock_deviations", "Lageravvikelser just nu");
    add(found, stockState.erp.note);
    if (!stockState.items.length) add(found, "Inga lageravvikelser just nu.");
    for (const each of stockState.items.slice(0, LIST_LIMIT)) add(found, each.text, each.source);
    results.push(found);
  }
  if (topics.has("machines")) {
    const found = result("machine_replacement", "Maskiner att byta eller bevaka");
    const flagged = fleet.filter((m) => m.status !== "ok");
    if (!fleet.length) add(found, "Inga maskiner finns registrerade.");
    else if (!flagged.length) add(found, `Alla ${fleet.length} maskiner är OK utifrån de senaste 12 månaderna.`);
    for (const entry of flagged.slice(0, LIST_LIMIT)) {
      add(found, machineLine(entry, seesFinance(actor)), { kind: "machine", id: entry.machine.id, label: entry.label });
    }
    results.push(found);
  }
  return results;
}
