// Work orders, the clock, travel, photos, the invoice basis, customers,
// machines and prices: a copy of backend/app/workshop/{work_order_service,
// field_service,billing,registry_service}.py.

import { can } from "../shared/roles.ts";
import {
  invalidBody,
  type Actor,
  type BasisLine,
  type Body,
  type Charge,
  type ChargeKind,
  type Customer,
  type InvoiceBasis,
  type Machine,
  type Priority,
  type State,
  type WorkOrder,
  type WorkSession,
  Fail,
  clean,
  conflict,
  dateValue,
  forbidden,
  has,
  invalid,
  localDate,
  money,
  moneyText,
  moment,
  newId,
  notFound,
  nowIso,
  number,
  oneOf,
  percent,
  price,
  record,
  requiredText,
  text,
  unprocessable,
} from "./core.ts";
import { WORK_ORDER_CLOSED, getPart, netLotQuantities, netQuantities } from "./stock.ts";

const CLOSED = ["completed", "invoiced"];
const PRIORITIES: Priority[] = ["low", "normal", "high", "urgent"];
const OFFICE_FIELDS = ["description", "assigned_to", "billed_hours", "priority", "planned_date", "hourly_rate", "machine_id", "customer_reference"];

function reference(body: Body): string | null {
  return (text(body, "customer_reference", { max: 100 }) ?? "").trim() || null;
}
const WORK_ORDER_INVOICED = "The work order is already invoiced";
const JOB_CLOSED_FOR_CHARGES = "Travel can be changed until the job is completed. The office adjusts it after that.";
const NOT_YOURS = "Only the one who added it, or the office, can remove it";
const MAX_ACTION_AGE_MS = 30 * 86_400_000;
const ASSIGNABLE = ["technician", "warehouse", "customer_admin", "workshop_manager"];

export function getOrder(state: State, id: string): WorkOrder {
  const order = state.workOrders.find((item) => item.id === id);
  if (!order) throw notFound("Work order");
  return order;
}

const isOffice = (actor: Actor) => can(actor.role, "manage_work_orders");

export function checkMayWorkOn(order: WorkOrder, actor: Actor) {
  if (isOffice(actor)) return;
  if (order.assigned_to && order.assigned_to !== actor.id) throw forbidden("The work order is assigned to another technician");
}

function sessionsOf(state: State, orderId: string): WorkSession[] {
  return state.sessions.filter((session) => session.work_order_id === orderId);
}

const running = (session: WorkSession) => session.started_at !== null && session.ended_at === null;

function runningSession(state: State, orderId: string): WorkSession | undefined {
  return sessionsOf(state, orderId).find(running);
}

function workedSeconds(state: State, orderId: string): number {
  return sessionsOf(state, orderId).filter((session) => !running(session)).reduce((sum, session) => sum + session.seconds, 0);
}

export function elapsedSeconds(state: State, orderId: string): number {
  const current = runningSession(state, orderId);
  const extra = current ? Math.max(0, Math.floor((Date.now() - Date.parse(current.started_at as string)) / 1000)) : 0;
  return workedSeconds(state, orderId) + extra;
}

/** Every started quarter counts, at least one. */
export function billableHours(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 900)) / 4;
}

function actionTime(at: string | null): string {
  const current = nowIso();
  if (!at || at > current) return current;
  if (Date.parse(at) < Date.parse(current) - MAX_ACTION_AGE_MS) throw unprocessable("The time is more than 30 days old");
  return at;
}

function endSession(session: WorkSession, at: string) {
  session.ended_at = at > (session.started_at as string) ? at : (session.started_at as string);
  session.seconds = Math.floor((Date.parse(session.ended_at) - Date.parse(session.started_at as string)) / 1000);
}

function lastEnd(sessions: WorkSession[]): string | null {
  const ends = sessions.map((session) => session.ended_at).filter((at): at is string => at !== null).sort();
  return ends[ends.length - 1] ?? null;
}

export function orderResponse(state: State, order: WorkOrder) {
  const current = runningSession(state, order.id);
  return {
    id: order.id,
    order_number: order.order_number,
    description: order.description,
    status: order.status,
    created_at: order.created_at,
    machine_id: order.machine_id,
    assigned_to: order.assigned_to,
    work_text: order.work_text,
    priority: order.priority,
    planned_date: order.planned_date,
    customer_reference: order.customer_reference ?? null,
    timer_started_at: current?.started_at ?? null,
    worked_seconds: workedSeconds(state, order.id),
    billed_hours: order.billed_hours === null ? null : order.billed_hours.toFixed(2),
    hourly_rate: moneyText(order.hourly_rate),
    completed_at: order.completed_at,
    completed_by: order.completed_by,
    invoiced_at: order.invoiced_at,
    invoiced_by: order.invoiced_by,
    work_text_edited_at: order.work_text_edited_at,
    work_text_edited_by: order.work_text_edited_by,
  };
}

export function listOrders(state: State) {
  return [...state.workOrders].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((order) => orderResponse(state, order));
}

function audit(state: State, order: WorkOrder, action: string, userId: string, details: Record<string, unknown>) {
  record(state, action, userId, "work_order", order.id, { order_number: order.order_number, ...details });
}

function checkMachine(state: State, machineId: string | null) {
  if (!machineId) return;
  const machine = state.machines.find((item) => item.id === machineId);
  if (!machine) throw notFound("Machine");
  if (machine.archived_at) throw conflict("The machine is archived");
  if (state.customers.find((item) => item.id === machine.customer_id)?.archived_at) throw conflict("The machine's customer is archived");
}

function checkAssignee(state: State, userId: string | null) {
  if (!userId) return;
  const user = state.users.find((item) => item.id === userId);
  if (!user || !user.is_active || !ASSIGNABLE.includes(user.role)) {
    throw new Fail(422, "The assignee must be an active technician in your company");
  }
}

function nextOrderNumber(state: State): string {
  const numbers = state.workOrders.map((order) => order.order_number).filter((value) => /^\d+$/.test(value)).map(Number);
  return String(numbers.length ? Math.max(...numbers) + 1 : 1001);
}

export function createOrder(state: State, body: Body) {
  const machineId = text(body, "machine_id");
  const assignedTo = text(body, "assigned_to");
  checkMachine(state, machineId);
  checkAssignee(state, assignedTo);
  const orderNumber = (text(body, "order_number", { max: 50 }) ?? "").trim() || nextOrderNumber(state);
  if (state.workOrders.some((order) => order.order_number === orderNumber)) throw conflict("Work order already exists");
  const order: WorkOrder = {
    id: newId(),
    order_number: orderNumber,
    description: text(body, "description", { max: 10_000 }),
    status: "open",
    created_at: nowIso(),
    machine_id: machineId,
    assigned_to: assignedTo,
    work_text: null,
    work_text_edited_at: null,
    work_text_edited_by: null,
    priority: oneOf(body, "priority", PRIORITIES, "normal"),
    planned_date: dateValue(body, "planned_date"),
    customer_reference: reference(body),
    billed_hours: null,
    hourly_rate: null,
    completed_at: null,
    completed_by: null,
    invoiced_at: null,
    invoiced_by: null,
  };
  state.workOrders.push(order);
  return orderResponse(state, order);
}

function writeText(state: State, order: WorkOrder, value: string | null, basedOn: string | null, writtenAt: string, userId: string) {
  const current = order.work_text;
  if (value === current) return;
  if (current && (basedOn ?? "") !== current) {
    const currentAt = order.work_text_edited_at;
    if (currentAt && currentAt > writtenAt) {
      if (value) {
        state.textVersions.push({ id: newId(), work_order_id: order.id, text: value, reason: "older_edit", written_by: userId, written_at: writtenAt, saved_at: nowIso() });
      }
      return;
    }
    state.textVersions.push({
      id: newId(), work_order_id: order.id, text: current, reason: "replaced", written_by: order.work_text_edited_by, written_at: currentAt, saved_at: nowIso(),
    });
  }
  if (order.status === "completed") audit(state, order, "work_order.text_adjusted", userId, { from: current, to: value });
  order.work_text = value;
  order.work_text_edited_at = writtenAt;
  order.work_text_edited_by = userId;
}

export function updateOrder(state: State, actor: Actor, id: string, body: Body) {
  const order = getOrder(state, id);
  const office = OFFICE_FIELDS.filter((field) => has(body, field));
  if (!(isOffice(actor) || can(actor.role, "work_on_jobs"))) throw forbidden("You cannot change work orders");
  if (office.length && !isOffice(actor)) throw forbidden(`Only the office can change ${[...office].sort().join(", ")}`);
  checkMayWorkOn(order, actor);
  if (office.length && order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
  if (has(body, "work_text")) {
    if (order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
    const basedOn = has(body, "work_text_based_on") ? text(body, "work_text_based_on", { max: 10_000 }) : order.work_text;
    writeText(state, order, text(body, "work_text", { max: 10_000 }), basedOn, actionTime(moment(body, "work_text_edited_at")), actor.id);
  }
  if (has(body, "description")) order.description = text(body, "description", { max: 10_000 });
  if (has(body, "customer_reference")) order.customer_reference = reference(body);
  if (has(body, "priority")) {
    if (body.priority === null) throw new Fail(422, "priority must be one of low, normal, high, urgent");
    order.priority = oneOf(body, "priority", PRIORITIES);
  }
  if (has(body, "planned_date")) order.planned_date = dateValue(body, "planned_date");
  if (has(body, "machine_id")) {
    const machineId = text(body, "machine_id");
    if (machineId !== order.machine_id) {
      if (CLOSED.includes(order.status)) throw conflict(WORK_ORDER_CLOSED);
      checkMachine(state, machineId);
      order.machine_id = machineId;
    }
  }
  if (has(body, "hourly_rate")) {
    const rate = price(body, "hourly_rate");
    if (rate !== order.hourly_rate) {
      audit(state, order, "work_order.rate_adjusted", actor.id, { from: moneyText(order.hourly_rate), to: moneyText(rate) });
      order.hourly_rate = rate;
    }
  }
  if (has(body, "assigned_to")) {
    const assignee = text(body, "assigned_to");
    checkAssignee(state, assignee);
    order.assigned_to = assignee;
  }
  if (has(body, "billed_hours")) {
    if (order.status !== "completed") throw conflict("Hours can be adjusted when the job is completed and not yet invoiced");
    const hours = number(body, "billed_hours", { min: 0, max: 9999, places: 2 });
    if (hours === null) throw new Fail(422, "billed_hours must be a number");
    if (hours !== order.billed_hours) {
      audit(state, order, "work_order.hours_adjusted", actor.id, {
        from: order.billed_hours === null ? null : order.billed_hours.toFixed(2), to: hours.toFixed(2),
      });
    }
    order.billed_hours = hours;
  }
  return orderResponse(state, order);
}

export function startOrder(state: State, actor: Actor, id: string, body: Body) {
  const pressed = actionTime(moment(body, "at"));
  const order = getOrder(state, id);
  checkMayWorkOn(order, actor);
  if (CLOSED.includes(order.status)) throw conflict(WORK_ORDER_CLOSED);
  const current = runningSession(state, order.id);
  if (current && current.user_id !== actor.id) throw conflict("The clock on this work order runs for someone else. Pause it first.");
  const elsewhere = state.sessions.find((session) => session.user_id === actor.id && running(session) && session.work_order_id !== order.id);
  if (elsewhere) {
    endSession(elsewhere, pressed);
    const other = getOrder(state, elsewhere.work_order_id);
    if (other.status === "in_progress") other.status = "paused";
  }
  if (!order.assigned_to) order.assigned_to = actor.id;
  if (!current) {
    const previous = lastEnd(state.sessions.filter((session) => session.user_id === actor.id));
    state.sessions.push({
      id: newId(), work_order_id: order.id, user_id: actor.id,
      started_at: previous && previous > pressed ? previous : pressed, ended_at: null, seconds: 0,
    });
  }
  order.status = "in_progress";
  return orderResponse(state, order);
}

function stopClock(state: State, orderId: string, at: string) {
  const current = runningSession(state, orderId);
  if (current) endSession(current, at);
}

export function pauseOrder(state: State, actor: Actor, id: string, body: Body) {
  const pressed = actionTime(moment(body, "at"));
  const order = getOrder(state, id);
  checkMayWorkOn(order, actor);
  if (CLOSED.includes(order.status)) throw conflict(WORK_ORDER_CLOSED);
  stopClock(state, order.id, pressed);
  order.status = "paused";
  return orderResponse(state, order);
}

export function completeOrder(state: State, actor: Actor, id: string, body: Body) {
  const pressed = actionTime(moment(body, "at"));
  const workText = text(body, "work_text", { max: 10_000 });
  const order = getOrder(state, id);
  checkMayWorkOn(order, actor);
  if (CLOSED.includes(order.status)) throw conflict("The work order is already completed");
  // The standing orders for internal and warranty material (stock.ts).
  if (order.order_number === "INTERN" || order.order_number === "GARANTI") throw conflict("Internal material orders are never completed or invoiced");
  stopClock(state, order.id, pressed);
  if (workText !== null) writeText(state, order, workText, order.work_text, pressed, actor.id);
  order.billed_hours = billableHours(workedSeconds(state, order.id));
  order.status = "completed";
  const ended = lastEnd(sessionsOf(state, order.id));
  order.completed_at = ended && ended > pressed ? ended : pressed;
  order.completed_by = actor.id;
  return orderResponse(state, order);
}

export function reopenOrder(state: State, actor: Actor, id: string) {
  const order = getOrder(state, id);
  if (order.status !== "completed") throw conflict("Only a completed, not yet invoiced work order can be reopened");
  audit(state, order, "work_order.reopened", actor.id, { billed_hours: order.billed_hours === null ? null : order.billed_hours.toFixed(2) });
  order.status = "paused";
  order.billed_hours = null;
  order.completed_at = null;
  order.completed_by = null;
  return orderResponse(state, order);
}

// -------------------------
// Prices and the invoice basis
// -------------------------

const LINE_TEXT: Record<string, string> = { labor: "Arbete", travel_time: "Restid", callout: "Framkörning", mileage: "Milersättning" };
const LINE_UNIT: Record<string, string> = { labor: "h", travel_time: "h", callout: "st", mileage: "km" };

type CompanyPrices = {
  hourly_rate: number;
  travel_rate: number | null;
  callout_fee: number | null;
  mileage_rate: number | null;
  vat_percent: number;
  configured: boolean;
  updated_at: string | null;
  updated_by: string | null;
};

// The configuration's defaults (WORKSHOP_* in the backend's .env.example).
const DEFAULT_PRICES: CompanyPrices = {
  hourly_rate: 895, travel_rate: null, callout_fee: null, mileage_rate: null, vat_percent: 25,
  configured: false, updated_at: null, updated_by: null,
};

export function companyPrices(state: State): CompanyPrices {
  return state.prices ? { ...state.prices, configured: true } : DEFAULT_PRICES;
}

export function pricesResponse(state: State) {
  const prices = companyPrices(state);
  return {
    hourly_rate: moneyText(prices.hourly_rate),
    travel_rate: moneyText(prices.travel_rate),
    callout_fee: moneyText(prices.callout_fee),
    mileage_rate: moneyText(prices.mileage_rate),
    vat_percent: moneyText(prices.vat_percent),
    configured: prices.configured,
    updated_at: prices.updated_at,
    updated_by: prices.updated_by,
  };
}

const PRICE_FIELDS = ["hourly_rate", "travel_rate", "callout_fee", "mileage_rate", "vat_percent"] as const;

export function updatePrices(state: State, userId: string, body: Body) {
  const next = {
    hourly_rate: price(body, "hourly_rate", true) as number,
    travel_rate: price(body, "travel_rate"),
    callout_fee: price(body, "callout_fee"),
    mileage_rate: price(body, "mileage_rate"),
    vat_percent: percent(body, "vat_percent", true) as number,
  };
  const before = companyPrices(state);
  const changes: Record<string, unknown> = {};
  for (const field of PRICE_FIELDS) {
    if (before[field] !== next[field]) changes[field] = { from: moneyText(before[field]), to: moneyText(next[field]) };
  }
  state.prices = { ...next, updated_at: nowIso(), updated_by: userId };
  if (Object.keys(changes).length) record(state, "prices.changed", userId, "workshop_settings", null, { changes });
  return pricesResponse(state);
}

export function machineAndCustomer(state: State, order: WorkOrder): [Machine | null, Customer | null] {
  if (!order.machine_id) return [null, null];
  const machine = state.machines.find((item) => item.id === order.machine_id) ?? null;
  const customer = machine ? state.customers.find((item) => item.id === machine.customer_id) ?? null : null;
  return [machine, customer];
}

export function orderRate(order: WorkOrder, customer: Customer | null, prices: CompanyPrices): [number, "order" | "customer" | "company"] {
  if (order.hourly_rate !== null) return [order.hourly_rate, "order"];
  if (customer?.hourly_rate !== null && customer?.hourly_rate !== undefined) return [customer.hourly_rate, "customer"];
  return [prices.hourly_rate, "company"];
}

function chargePrice(charge: Charge, prices: CompanyPrices, rate: number): number | null {
  if (charge.unit_price !== null) return charge.unit_price;
  if (charge.kind === "travel_time") return prices.travel_rate ?? rate;
  return charge.kind === "callout" ? prices.callout_fee : prices.mileage_rate;
}

type ChargeRow = { charge: Charge; price: number | null; amount: number | null };

function chargeRows(state: State, order: WorkOrder, prices: CompanyPrices, rate: number): ChargeRow[] {
  return state.charges
    .filter((charge) => charge.work_order_id === order.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((charge) => {
      const unit = chargePrice(charge, prices, rate);
      return { charge, price: unit, amount: unit === null ? null : money(unit * charge.quantity) };
    });
}

export function chargeResponse(row: ChargeRow) {
  return {
    id: row.charge.id,
    kind: row.charge.kind,
    quantity: row.charge.quantity.toFixed(2),
    note: row.charge.note,
    user_id: row.charge.user_id,
    created_at: row.charge.created_at,
    unit_price: moneyText(row.price),
    price_adjusted: row.charge.unit_price !== null,
    amount: moneyText(row.amount),
  };
}

type PartLine = {
  part_id: string;
  article_number: string;
  name: string;
  location: string | null;
  unit: string;
  quantity: number;
  unit_price: number;
  list_price: number;
  price_adjusted: boolean;
  amount: number;
  lots: { lot_id: string; number: string; best_before: string | null; quantity: number }[];
};

function partLines(state: State, order: WorkOrder): PartLine[] {
  const net = netQuantities(state, order.id);
  const own = new Map(state.partPrices.filter((row) => row.work_order_id === order.id).map((row) => [row.part_id, row.unit_price]));
  const lotNet = [...netLotQuantities(state, order.id)].filter(([, value]) => value > 0);
  const codes = new Map(state.locations.map((location) => [location.id, location.code]));
  const lines: PartLine[] = [];
  for (const [partId, amount] of net) {
    if (amount <= 0) continue;
    const part = getPart(state, partId);
    const unit = own.get(part.id) ?? part.unit_price;
    lines.push({
      part_id: part.id,
      article_number: part.article_number,
      name: part.name,
      location: part.default_location_id ? codes.get(part.default_location_id) ?? null : null,
      unit: part.unit,
      quantity: amount,
      unit_price: unit,
      list_price: part.unit_price,
      price_adjusted: own.has(part.id),
      amount: money(unit * amount),
      lots: lotNet
        .filter(([key]) => key.startsWith(`${part.id}|`))
        .map(([key, value]) => {
          const lot = state.lots.find((item) => item.id === key.split("|")[1]);
          return { lot_id: lot?.id ?? "", number: lot?.number ?? "", best_before: lot?.best_before ?? null, quantity: value };
        })
        .sort((a, b) => a.number.localeCompare(b.number)),
    });
  }
  return lines.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

type Basis = {
  frozen: boolean;
  created_at: string | null;
  created_by: string | null;
  lines: BasisLine[];
  billed_to: Record<string, string | null> | null;
  hourly_rate: number;
  rate_source: string;
  parts_discount_percent: number;
  vat_percent: number;
  net_amount: number;
  vat_amount: number;
  total_amount: number;
  unpriced: number;
  // How the backend's Decimals print: the hours as stored or computed, and
  // whether a computed basis has a customer (whose discount is numeric(5,2)).
  hoursText: string;
  hasCustomer: boolean;
};

function computeBasis(prices: CompanyPrices, hours: number, hoursText: string, rate: number, source: string, customer: Customer | null, charges: ChargeRow[], lines: PartLine[]): Basis {
  const discount = customer?.parts_discount_percent ?? 0;
  const rows: BasisLine[] = [{
    kind: "labor", ref_id: null, article_number: null, description: LINE_TEXT.labor as string, quantity: hours,
    unit: "h", unit_price: rate, discount_percent: 0, amount: money(hours * rate), price_adjusted: source === "order",
  }];
  for (const row of charges) {
    rows.push({
      kind: row.charge.kind, ref_id: row.charge.id, article_number: null,
      description: (LINE_TEXT[row.charge.kind] as string) + (row.charge.note ? `, ${row.charge.note}` : ""),
      quantity: row.charge.quantity, unit: LINE_UNIT[row.charge.kind] as string, unit_price: row.price, discount_percent: 0,
      amount: row.amount, price_adjusted: row.charge.unit_price !== null,
    });
  }
  for (const line of lines) {
    rows.push({
      kind: "part", ref_id: line.part_id, article_number: line.article_number, description: line.name,
      quantity: line.quantity, unit: line.unit, unit_price: line.unit_price, discount_percent: discount,
      amount: money((line.unit_price * line.quantity * (100 - discount)) / 100), price_adjusted: line.price_adjusted,
    });
  }
  const net = money(rows.reduce((sum, row) => sum + (row.amount ?? 0), 0));
  const vat = money((net * prices.vat_percent) / 100);
  return {
    frozen: false, created_at: null, created_by: null, lines: rows, billed_to: null, hourly_rate: rate, rate_source: source,
    parts_discount_percent: discount, vat_percent: prices.vat_percent, net_amount: net, vat_amount: vat,
    total_amount: money(net + vat), unpriced: rows.filter((row) => row.amount === null).length,
    hoursText, hasCustomer: customer !== null,
  };
}

function frozenBasis(basis: InvoiceBasis): Basis {
  const labor = basis.lines.find((line) => line.kind === "labor");
  const parts = basis.lines.filter((line) => line.kind === "part");
  return {
    frozen: true, created_at: basis.created_at, created_by: basis.created_by, lines: basis.lines,
    billed_to: {
      customer_name: basis.customer_name, customer_org_number: basis.customer_org_number, customer_address: basis.customer_address,
      customer_email: basis.customer_email, customer_terms: basis.customer_terms, machine: basis.machine, work_text: basis.work_text,
    },
    hourly_rate: labor?.unit_price ?? 0, rate_source: "frozen", parts_discount_percent: parts[0]?.discount_percent ?? 0,
    vat_percent: basis.vat_percent, net_amount: basis.net_amount, vat_amount: basis.vat_amount, total_amount: basis.total_amount, unpriced: 0,
    hoursText: (labor?.quantity ?? 0).toFixed(3), hasCustomer: true,
  };
}

export function pricedOrder(state: State, order: WorkOrder) {
  const [machine, customer] = machineAndCustomer(state, order);
  const prices = companyPrices(state);
  const [rate, source] = orderRate(order, customer, prices);
  const lines = partLines(state, order);
  const charges = chargeRows(state, order, prices, rate);
  const frozen = state.bases.find((basis) => basis.work_order_id === order.id);
  let basis: Basis;
  if (frozen) {
    basis = frozenBasis(frozen);
    const invoiced = new Map(frozen.lines.filter((line) => line.kind === "part").map((line) => [line.ref_id, line.unit_price ?? 0]));
    for (const line of lines) {
      const unit = invoiced.get(line.part_id);
      if (unit !== undefined) {
        line.unit_price = unit;
        line.amount = money(unit * line.quantity);
      }
    }
  } else {
    const hours = order.billed_hours ?? billableHours(elapsedSeconds(state, order.id));
    // billed_hours is numeric(5,2); a running count prints as Decimal(q) / 4.
    const hoursText = order.billed_hours !== null ? order.billed_hours.toFixed(2) : String(hours);
    basis = computeBasis(prices, hours, hoursText, rate, source, customer, charges, lines);
  }
  return { machine, customer, lines, charges, basis };
}

// A discount as the backend prints it: stored ones with two decimals, the
// literal zero of labour and travel (and of a basis without customer) as "0".
function discountText(basis: Basis, kind: string, value: number): string {
  if (basis.frozen) return value.toFixed(2);
  return kind === "part" && basis.hasCustomer ? value.toFixed(2) : "0";
}

export function basisResponse(basis: Basis) {
  const { hoursText: _hours, hasCustomer: _customer, ...shown } = basis;
  const hasParts = basis.lines.some((line) => line.kind === "part");
  return {
    ...shown,
    lines: basis.lines.map((line) => ({
      ...line,
      unit_price: moneyText(line.unit_price),
      discount_percent: discountText(basis, line.kind, line.discount_percent),
      amount: moneyText(line.amount),
    })),
    hourly_rate: moneyText(basis.hourly_rate),
    parts_discount_percent: (basis.frozen ? hasParts : basis.hasCustomer) ? basis.parts_discount_percent.toFixed(2) : "0",
    vat_percent: moneyText(basis.vat_percent),
    net_amount: moneyText(basis.net_amount),
    vat_amount: moneyText(basis.vat_amount),
    total_amount: moneyText(basis.total_amount),
  };
}

export function describeMachine(machine: Machine | null): string | null {
  if (!machine) return null;
  const value = `${machine.machine_number} ${machine.model}`;
  return machine.registration_number ? `${value}, ${machine.registration_number}` : value;
}

export function markInvoiced(state: State, actor: Actor, id: string) {
  const order = getOrder(state, id);
  if (order.status !== "completed") throw conflict("Only a completed work order can be invoiced");
  const { basis, machine, customer } = pricedOrder(state, order);
  if (basis.unpriced) throw conflict("Every row needs a price before the work order is invoiced");
  state.bases.push({
    id: newId(), work_order_id: order.id, order_number: order.order_number, customer_id: customer?.id ?? null,
    customer_name: customer?.name ?? null, customer_org_number: customer?.org_number ?? null, customer_address: customer?.address ?? null,
    customer_email: customer?.email ?? null, customer_terms: customer?.terms ?? null, machine: describeMachine(machine),
    work_text: order.work_text, vat_percent: basis.vat_percent, net_amount: basis.net_amount, vat_amount: basis.vat_amount,
    total_amount: basis.total_amount, lines: basis.lines.map((line) => ({ ...line })), created_by: actor.id, created_at: nowIso(),
  });
  order.status = "invoiced";
  order.invoiced_at = nowIso();
  order.invoiced_by = actor.id;
  audit(state, order, "work_order.invoiced", actor.id, {
    billed_hours: order.billed_hours === null ? null : order.billed_hours.toFixed(2),
    net_amount: moneyText(basis.net_amount), vat_amount: moneyText(basis.vat_amount), total_amount: moneyText(basis.total_amount),
  });
  return orderResponse(state, order);
}

export function setPartPrice(state: State, actor: Actor, orderId: string, partId: string, body: Body) {
  if (!has(body, "unit_price")) throw invalid("unit_price", "Field required");
  const unit = price(body, "unit_price");
  const order = getOrder(state, orderId);
  if (order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
  if ((netQuantities(state, order.id).get(partId) ?? 0) <= 0) throw conflict("The part is not on the work order");
  const part = getPart(state, partId);
  const index = state.partPrices.findIndex((row) => row.work_order_id === order.id && row.part_id === partId);
  const current = index >= 0 ? state.partPrices[index] : undefined;
  const before = current ? current.unit_price : part.unit_price;
  if (unit === null) {
    if (index >= 0) state.partPrices.splice(index, 1);
  } else if (current) {
    current.unit_price = unit;
    current.set_by = actor.id;
  } else {
    state.partPrices.push({ work_order_id: order.id, part_id: partId, unit_price: unit, set_by: actor.id });
  }
  const after = unit ?? part.unit_price;
  if ((current === undefined) !== (unit === null) || before !== after) {
    audit(state, order, "work_order.price_adjusted", actor.id, {
      article_number: part.article_number, from: moneyText(before), to: moneyText(after), own_price: unit !== null,
    });
  }
  return orderDetail(state, order.id);
}

function photoResponse(photo: State["photos"][number]) {
  return { ...photo };
}

function photosOf(state: State, orderId: string) {
  return state.photos
    .filter((photo) => photo.work_order_id === orderId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map(photoResponse);
}

export function machineHistory(state: State, machineId: string, exclude: string | null) {
  return state.workOrders
    .filter((order) => order.machine_id === machineId && CLOSED.includes(order.status) && order.id !== exclude)
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
    .map((order) => ({
      work_order_id: order.id,
      order_number: order.order_number,
      status: order.status,
      completed_at: order.completed_at,
      completed_by: order.completed_by,
      text: order.work_text || order.description,
      parts: [...netQuantities(state, order.id)]
        .filter(([, value]) => value > 0)
        .map(([partId, value]) => {
          const part = getPart(state, partId);
          return { part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit, quantity: value };
        })
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
      photos: photosOf(state, order.id),
    }));
}

export function history(state: State, machineId: string) {
  if (!state.machines.some((machine) => machine.id === machineId)) throw notFound("Machine");
  return machineHistory(state, machineId, null);
}

export function customerResponse(customer: Customer) {
  const { archived_by: _by, ...rest } = customer;
  return { ...rest, hourly_rate: moneyText(customer.hourly_rate), parts_discount_percent: moneyText(customer.parts_discount_percent) };
}

export function machineResponse(machine: Machine) {
  const { archived_by: _by, ...rest } = machine;
  return rest;
}

export function orderDetail(state: State, id: string) {
  const order = getOrder(state, id);
  const { machine, customer, lines, charges, basis } = pricedOrder(state, order);
  const now = Date.now();
  // Python's sum(..., Decimal("0")): "0" when nothing is added.
  const sum = (kinds: string[]) => {
    const amounts = basis.lines.filter((line) => kinds.includes(line.kind) && line.amount !== null).map((line) => line.amount as number);
    return amounts.length ? moneyText(money(amounts.reduce((total, amount) => total + amount, 0))) : "0";
  };
  const labor = basis.lines.find((line) => line.kind === "labor") as BasisLine;
  return {
    work_order: orderResponse(state, order),
    customer: customer ? customerResponse(customer) : null,
    machine: machine ? machineResponse(machine) : null,
    machine_history: machine ? machineHistory(state, machine.id, order.id) : [],
    lines: lines.map((line) => ({ ...line, unit_price: moneyText(line.unit_price), list_price: moneyText(line.list_price), amount: moneyText(line.amount) })),
    sessions: sessionsOf(state, order.id).map((session) => ({
      id: session.id, user_id: session.user_id, started_at: session.started_at, ended_at: session.ended_at,
      seconds: running(session) ? Math.max(0, Math.floor((now - Date.parse(session.started_at as string)) / 1000)) : session.seconds,
    })),
    charges: charges.map(chargeResponse),
    photos: photosOf(state, order.id),
    text_versions: state.textVersions
      .filter((version) => version.work_order_id === order.id)
      .sort((a, b) => b.saved_at.localeCompare(a.saved_at))
      .map(({ work_order_id: _order, ...version }) => version),
    hourly_rate: moneyText(basis.hourly_rate),
    hours: basis.hoursText,
    labor_amount: moneyText(labor.amount),
    parts_amount: sum(["part"]),
    charges_amount: sum(["travel_time", "callout", "mileage"]),
    unpriced_charges: basis.unpriced,
    total_amount: moneyText(basis.net_amount),
    basis: basisResponse(basis),
    invoice_facts: invoiceFacts(state, order, customer, machine),
  };
}

// What the invoice basis says besides its rows (billing.work_facts): the
// customer's number and reference, the order, when and by whom.
function invoiceFacts(state: State, order: WorkOrder, customer: Customer | null | undefined, machine: Machine | null | undefined) {
  const sessions = sessionsOf(state, order.id).filter((session) => session.started_at).sort((a, b) => (a.started_at as string).localeCompare(b.started_at as string));
  const days = [...new Set(sessions.map((session) => localDate(session.started_at as string)))].sort();
  if (!days.length && order.completed_at) days.push(localDate(order.completed_at));
  const ids: string[] = [];
  for (const session of sessions) if (session.user_id && !ids.includes(session.user_id)) ids.push(session.user_id);
  if (order.completed_by && !ids.includes(order.completed_by)) ids.push(order.completed_by);
  const name = (email: string) => {
    const words = (email.split("@")[0] ?? "").split(/[._-]+/).filter(Boolean);
    return words.length && words.every((word) => /^\p{L}+$/u.test(word))
      ? words.map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase()).join(" ")
      : email;
  };
  return {
    customer_number: customer?.customer_number ?? null,
    customer_reference: order.customer_reference ?? null,
    order_text: order.description,
    work_from: days[0] ?? null,
    work_to: days[days.length - 1] ?? null,
    technicians: ids.flatMap((id) => {
      const user = state.users.find((item) => item.id === id);
      return user ? [name(user.email)] : [];
    }),
    machine_number: machine?.machine_number ?? null,
    registration_number: machine?.registration_number ?? null,
  };
}

// -------------------------
// Travel and photos
// -------------------------

const CHARGE_LIMITS: Record<ChargeKind, number> = { travel_time: 24, callout: 10, mileage: 5000 };
const CHARGE_STEPS: Record<ChargeKind, number> = { travel_time: 0.25, callout: 1, mileage: 0.1 };
const CHARGE_STEP_TEXT: Record<ChargeKind, string> = {
  travel_time: "Travel time is given in quarter hours",
  callout: "Call-outs are whole numbers",
  mileage: "Kilometres have at most one decimal",
};

function checkChargeQuantity(kind: ChargeKind, value: number, field: (message: string) => Fail) {
  if (value > CHARGE_LIMITS[kind]) throw field(`At most ${CHARGE_LIMITS[kind]} on one row`);
  const steps = value / CHARGE_STEPS[kind];
  if (Math.abs(steps - Math.round(steps)) > 1e-6) throw field(CHARGE_STEP_TEXT[kind]);
}

function closedForCharges(order: WorkOrder, actor: Actor) {
  return order.status === "invoiced" || (CLOSED.includes(order.status) && !isOffice(actor));
}

function pricedCharge(state: State, order: WorkOrder, charge: Charge) {
  const [, customer] = machineAndCustomer(state, order);
  const prices = companyPrices(state);
  const [rate] = orderRate(order, customer, prices);
  const unit = chargePrice(charge, prices, rate);
  return chargeResponse({ charge, price: unit, amount: unit === null ? null : money(unit * charge.quantity) });
}

export function addCharge(state: State, actor: Actor, orderId: string, body: Body) {
  const kind = oneOf(body, "kind", ["travel_time", "callout", "mileage"] as const);
  const amount = number(body, "quantity", { required: true, gt: 0, places: 2 }) as number;
  const note = clean(text(body, "note", { max: 500 }));
  checkChargeQuantity(kind, amount, invalidBody);
  const order = getOrder(state, orderId);
  checkMayWorkOn(order, actor);
  if (closedForCharges(order, actor)) throw conflict(JOB_CLOSED_FOR_CHARGES);
  const charge: Charge = {
    id: newId(), work_order_id: order.id, kind, quantity: amount, note,
    unit_price: null, user_id: actor.id, created_at: nowIso(),
  };
  state.charges.push(charge);
  return pricedCharge(state, order, charge);
}

function getCharge(state: State, order: WorkOrder, chargeId: string): Charge {
  const charge = state.charges.find((item) => item.id === chargeId && item.work_order_id === order.id);
  if (!charge) throw notFound("Charge");
  return charge;
}

export function removeCharge(state: State, actor: Actor, orderId: string, chargeId: string) {
  const order = getOrder(state, orderId);
  const charge = getCharge(state, order, chargeId);
  if (charge.user_id !== actor.id && !isOffice(actor)) throw forbidden(NOT_YOURS);
  if (closedForCharges(order, actor)) throw conflict(JOB_CLOSED_FOR_CHARGES);
  audit(state, order, "work_order.charge_removed", actor.id, { kind: charge.kind, quantity: charge.quantity.toFixed(2), added_by: charge.user_id });
  state.charges.splice(state.charges.indexOf(charge), 1);
}

export function adjustCharge(state: State, actor: Actor, orderId: string, chargeId: string, body: Body) {
  const order = getOrder(state, orderId);
  const charge = getCharge(state, order, chargeId);
  if (order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
  const show = (value: number | null) => (value === null ? null : value.toFixed(2));
  const before = { quantity: show(charge.quantity), unit_price: show(charge.unit_price), note: charge.note };
  if (has(body, "quantity")) {
    const amount = number(body, "quantity", { gt: 0, places: 2 });
    if (amount === null) throw new Fail(422, "quantity cannot be empty");
    checkChargeQuantity(charge.kind, amount, (message) => new Fail(422, message));
    charge.quantity = amount;
  }
  if (has(body, "unit_price")) charge.unit_price = price(body, "unit_price");
  if (has(body, "note")) charge.note = clean(text(body, "note", { max: 500 }));
  const after = { quantity: show(charge.quantity), unit_price: show(charge.unit_price), note: charge.note };
  const changes = Object.fromEntries(
    (Object.keys(before) as (keyof typeof before)[]).filter((key) => before[key] !== after[key]).map((key) => [key, { from: before[key], to: after[key] }]),
  );
  if (Object.keys(changes).length) audit(state, order, "work_order.charge_adjusted", actor.id, { kind: charge.kind, changes });
  return pricedCharge(state, order, charge);
}

const PHOTO_KINDS = ["damage", "nameplate", "finished", "other"] as const;

export function addPhoto(state: State, actor: Actor, orderId: string, form: Body, picture: { dataUrl: string; width: number; height: number }) {
  const kind = oneOf(form, "kind", PHOTO_KINDS, "other");
  const order = getOrder(state, orderId);
  checkMayWorkOn(order, actor);
  if (order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
  const photo = {
    id: newId(), work_order_id: order.id, machine_id: order.machine_id, kind, caption: clean(text(form, "caption", { max: 500 })),
    width: picture.width, height: picture.height, user_id: actor.id, created_at: nowIso(),
  };
  state.photos.push(photo);
  state.photoData[photo.id] = picture.dataUrl;
  return photoResponse(photo);
}

export function photoData(state: State, orderId: string, photoId: string): string {
  const photo = state.photos.find((item) => item.id === photoId && item.work_order_id === orderId);
  const data = photo ? state.photoData[photo.id] : undefined;
  if (!data) throw notFound("Photo");
  return data;
}

export function removePhoto(state: State, actor: Actor, orderId: string, photoId: string) {
  const order = getOrder(state, orderId);
  const photo = state.photos.find((item) => item.id === photoId && item.work_order_id === order.id);
  if (!photo) throw notFound("Photo");
  if (photo.user_id !== actor.id && !isOffice(actor)) throw forbidden(NOT_YOURS);
  if (order.status === "invoiced") throw conflict(WORK_ORDER_INVOICED);
  audit(state, order, "work_order.photo_removed", actor.id, { kind: photo.kind, added_by: photo.user_id });
  state.photos.splice(state.photos.indexOf(photo), 1);
  delete state.photoData[photo.id];
}

// -------------------------
// Customers and machines
// -------------------------

const CUSTOMER_NUMBER_EXISTS = "Customer number already exists";
const MACHINE_EXISTS = "Machine number already exists";

function getCustomer(state: State, id: string): Customer {
  const customer = state.customers.find((item) => item.id === id);
  if (!customer) throw notFound("Customer");
  return customer;
}

function getMachine(state: State, id: string): Machine {
  const machine = state.machines.find((item) => item.id === id);
  if (!machine) throw notFound("Machine");
  return machine;
}

function checkCustomerNumber(state: State, customer: Customer) {
  if (customer.customer_number && state.customers.some(
    (other) => other.id !== customer.id && other.customer_number?.trim().toUpperCase() === customer.customer_number?.trim().toUpperCase(),
  )) {
    throw conflict(CUSTOMER_NUMBER_EXISTS);
  }
}

function email(body: Body, field: string): string | null {
  const value = clean(text(body, field, { max: 255 }));
  if (value && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
    throw invalid(field, "value is not a valid email address: An email address must have an @-sign.");
  }
  return value;
}

export function listCustomers(state: State) {
  return [...state.customers].sort((a, b) => a.name.localeCompare(b.name)).map(customerResponse);
}

export function createCustomer(state: State, body: Body) {
  const customer: Customer = {
    id: newId(),
    name: requiredText(body, "name", 255).trim(),
    customer_number: clean(text(body, "customer_number", { max: 50 })),
    phone: clean(text(body, "phone", { max: 50 })),
    address: clean(text(body, "address", { max: 255 })),
    email: email(body, "email"),
    org_number: clean(text(body, "org_number", { max: 20 })),
    hourly_rate: price(body, "hourly_rate"),
    parts_discount_percent: percent(body, "parts_discount_percent") ?? 0,
    terms: clean(text(body, "terms", { max: 2000 })),
    archived_at: null,
    archived_by: null,
    created_at: nowIso(),
  };
  checkCustomerNumber(state, customer);
  state.customers.push(customer);
  return customerResponse(customer);
}

function logged(value: unknown) {
  return typeof value === "number" ? value.toFixed(2) : value;
}

function apply<T extends object>(entity: T, values: Partial<T>): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [field, value] of Object.entries(values)) {
    const current = (entity as Record<string, unknown>)[field];
    if (current !== value) {
      changes[field] = { from: logged(current), to: logged(value) };
      (entity as Record<string, unknown>)[field] = value;
    }
  }
  return changes;
}

export function updateCustomer(state: State, userId: string, id: string, body: Body) {
  const customer = getCustomer(state, id);
  if (has(body, "name") && body.name === null) throw unprocessable("The customer must have a name");
  if (has(body, "parts_discount_percent") && body.parts_discount_percent === null) {
    throw unprocessable("The discount cannot be empty; use 0 for none");
  }
  const values: Partial<Customer> = {};
  const limits: Record<string, number> = { name: 255, customer_number: 50, phone: 50, address: 255, org_number: 20, terms: 2000 };
  for (const [field, max] of Object.entries(limits)) {
    if (has(body, field)) (values as Record<string, unknown>)[field] = clean(text(body, field, { max }));
  }
  if (has(body, "email")) values.email = email(body, "email");
  if (has(body, "hourly_rate")) values.hourly_rate = price(body, "hourly_rate");
  if (has(body, "parts_discount_percent")) values.parts_discount_percent = percent(body, "parts_discount_percent") as number;
  checkCustomerNumber(state, { ...customer, ...values });
  const changes = apply(customer, values);
  if (Object.keys(changes).length) record(state, "customer.updated", userId, "customer", customer.id, { name: customer.name, changes });
  return customerResponse(customer);
}

function setArchived(state: State, entity: Customer | Machine, archive: boolean, userId: string, type: "customer" | "machine", details: Record<string, unknown>) {
  if (archive && entity.archived_at) throw conflict("It is already archived");
  if (!archive && !entity.archived_at) throw conflict("It is not archived");
  entity.archived_at = archive ? nowIso() : null;
  entity.archived_by = archive ? userId : null;
  record(state, `${type}.${archive ? "archived" : "restored"}`, userId, type, entity.id, details);
}

export function setCustomerArchived(state: State, userId: string, id: string, archive: boolean) {
  const customer = getCustomer(state, id);
  setArchived(state, customer, archive, userId, "customer", { name: customer.name });
  return customerResponse(customer);
}

function machineNumberTaken(state: State, value: string, otherThan: string | null) {
  return state.machines.some((machine) => machine.id !== otherThan && machine.machine_number.toUpperCase() === value.toUpperCase());
}

function year(body: Body): number | null {
  const value = number(body, "year", { min: 1900, max: 2100 });
  if (value !== null && !Number.isInteger(value)) throw invalid("year", "Input should be a valid integer");
  return value;
}

export function listMachines(state: State) {
  return [...state.machines].sort((a, b) => a.machine_number.localeCompare(b.machine_number)).map(machineResponse);
}

export function createMachine(state: State, body: Body) {
  const customer = getCustomer(state, requiredText(body, "customer_id"));
  if (customer.archived_at) throw conflict("The customer is archived");
  const machineNumber = requiredText(body, "machine_number", 50).trim();
  if (machineNumberTaken(state, machineNumber, null)) throw conflict(MACHINE_EXISTS);
  const machine: Machine = {
    id: newId(), machine_number: machineNumber, model: requiredText(body, "model", 255).trim(),
    registration_number: clean(text(body, "registration_number", { max: 30 })), year: year(body), customer_id: customer.id,
    notes: text(body, "notes"), archived_at: null, archived_by: null, created_at: nowIso(),
  };
  state.machines.push(machine);
  return machineResponse(machine);
}

export function updateMachine(state: State, userId: string, id: string, body: Body) {
  const machine = getMachine(state, id);
  for (const field of ["machine_number", "model", "customer_id"]) {
    if (has(body, field) && body[field] === null) throw unprocessable(`${field} cannot be empty`);
  }
  const values: Partial<Machine> = {};
  if (has(body, "machine_number")) {
    const value = requiredText(body, "machine_number", 50).trim();
    if (machineNumberTaken(state, value, machine.id)) throw conflict(MACHINE_EXISTS);
    values.machine_number = value;
  }
  if (has(body, "model")) values.model = requiredText(body, "model", 255).trim();
  if (has(body, "registration_number")) values.registration_number = clean(text(body, "registration_number", { max: 30 }));
  if (has(body, "year")) values.year = year(body);
  if (has(body, "notes")) values.notes = clean(text(body, "notes"));
  if (has(body, "customer_id")) {
    const ownerId = requiredText(body, "customer_id");
    if (ownerId !== machine.customer_id) {
      const owner = getCustomer(state, ownerId);
      if (owner.archived_at) throw conflict("The customer is archived");
      values.customer_id = owner.id;
    }
  }
  const changes = apply(machine, values);
  if (Object.keys(changes).length) record(state, "machine.updated", userId, "machine", machine.id, { machine_number: machine.machine_number, changes });
  return machineResponse(machine);
}

export function setMachineArchived(state: State, userId: string, id: string, archive: boolean) {
  const machine = getMachine(state, id);
  setArchived(state, machine, archive, userId, "machine", { machine_number: machine.machine_number });
  return machineResponse(machine);
}

export function technicians(state: State) {
  return state.users
    .filter((user) => user.is_active && ASSIGNABLE.includes(user.role))
    .sort((a, b) => a.email.localeCompare(b.email))
    .map((user) => ({ id: user.id, email: user.email }));
}

/** Users that appear in the workshop's records, as (id, email): not
 * every user (registry_service.get_user_identities). */
export function workshopUsers(state: State) {
  const referenced = new Set<string | null>([
    ...state.withdrawals.map((item) => item.user_id),
    ...state.receipts.map((item) => item.user_id),
    ...state.partNumbers.flatMap((item) => [item.created_by, item.retired_by]),
    ...state.reconciliations.flatMap((item) => [item.created_by, item.reviewed_by]),
    ...state.returns.map((item) => item.user_id),
    ...state.workOrders.flatMap((item) => [item.assigned_to, item.completed_by, item.invoiced_by]),
    ...state.movements.map((item) => item.user_id),
    ...state.locations.flatMap((item) => [item.created_by, item.archived_by]),
    ...state.lots.map((item) => item.created_by),
    ...state.counts.flatMap((item) => [item.created_by, item.submitted_by, item.approved_by, item.cancelled_by]),
    ...state.countEntries.map((item) => item.user_id),
    ...state.countUnknowns.flatMap((item) => [item.user_id, item.resolved_by]),
    ...state.sessions.map((item) => item.user_id),
    ...state.charges.map((item) => item.user_id),
    ...state.photos.map((item) => item.user_id),
    ...state.partPrices.map((item) => item.set_by),
    ...state.bases.map((item) => item.created_by),
    ...state.customers.map((item) => item.archived_by),
    ...state.machines.map((item) => item.archived_by),
    state.prices?.updated_by ?? null,
  ]);
  return state.users
    .filter((user) => referenced.has(user.id))
    .sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0))
    .map((user) => ({ id: user.id, email: user.email }));
}

