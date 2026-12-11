// Purchasing: suppliers, purchase suggestions and purchase orders, a copy
// of backend/app/workshop/purchasing_service.py. Goods arrive with
// ordinary receipts that name an order line (stock.ts createReceipt).

import {
  type Body,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type State,
  type Supplier,
  Fail,
  clean,
  conflict,
  dateValue,
  has,
  newId,
  notFound,
  nowIso,
  number,
  qty,
  record,
  requiredText,
  text,
  unprocessable,
} from "./core.ts";
import { checkQuantity, getPart } from "./stock.ts";

const SUPPLIER_EXISTS = "A supplier with that name already exists";
const ORDER_NOT_DRAFT = "Only a draft purchase order can be changed";
const ORDER_NOT_ORDERED = "The purchase order is not sent";
const ORDER_HAS_RECEIPTS = "Goods have already been received on the purchase order";
const ORDER_EMPTY = "A purchase order needs at least one part";
const SUPPLIER_ARCHIVED = "The supplier is archived";
const DUPLICATE_PART = "A part can only be on a purchase order once";

const key = (name: string) => name.trim().toUpperCase();

function getSupplier(state: State, id: string): Supplier {
  const supplier = state.suppliers.find((item) => item.id === id);
  if (!supplier) throw notFound("Supplier");
  return supplier;
}

function getOrder(state: State, id: string): PurchaseOrder {
  const order = state.purchaseOrders.find((item) => item.id === id);
  if (!order) throw notFound("Purchase order");
  return order;
}

function checkName(state: State, name: string, except: string | null) {
  if (state.suppliers.some((item) => item.id !== except && key(item.name) === key(name))) throw conflict(SUPPLIER_EXISTS);
}

export function listSuppliers(state: State, query: URLSearchParams) {
  const all = query.get("include_archived") === "true";
  return state.suppliers
    .filter((item) => all || item.archived_at === null)
    .sort((a, b) => key(a.name).localeCompare(key(b.name)))
    .map((item) => ({ ...item }));
}

export function createSupplier(state: State, body: Body) {
  const name = requiredText(body, "name", 255).trim();
  if (!name) throw unprocessable("The supplier must have a name");
  checkName(state, name, null);
  const supplier: Supplier = {
    id: newId(), name,
    customer_number: clean(text(body, "customer_number", { max: 100 })),
    email: clean(text(body, "email", { max: 255 })),
    phone: clean(text(body, "phone", { max: 50 })),
    notes: clean(text(body, "notes")),
    archived_at: null, created_at: nowIso(),
  };
  state.suppliers.push(supplier);
  return { ...supplier };
}

export function updateSupplier(state: State, id: string, body: Body) {
  const supplier = getSupplier(state, id);
  if (has(body, "name")) {
    const name = (text(body, "name", { max: 255 }) ?? "").trim();
    if (!name) throw unprocessable("The supplier must have a name");
    checkName(state, name, supplier.id);
    supplier.name = name;
  }
  for (const field of ["customer_number", "email", "phone", "notes"] as const) {
    if (has(body, field)) supplier[field] = clean(text(body, field));
  }
  if (has(body, "archived") && body.archived !== null) supplier.archived_at = body.archived ? nowIso() : null;
  return { ...supplier };
}

/** Part id -> ordered but not yet received, on sent orders. */
export function onOrder(state: State): Map<string, number> {
  const result = new Map<string, number>();
  for (const order of state.purchaseOrders) {
    if (order.status !== "ordered") continue;
    for (const line of order.lines) {
      result.set(line.part_id, qty((result.get(line.part_id) ?? 0) + Math.max(0, line.quantity - line.received_quantity)));
    }
  }
  return result;
}

function roundUp(value: number, whole: boolean): number {
  return whole ? Math.ceil(value - 1e-9) : Math.ceil(value * 1000 - 1e-6) / 1000;
}

export function suggestions(state: State) {
  const ordered = onOrder(state);
  const rows = [];
  for (const part of state.parts) {
    if (part.min_level === null) continue;
    const stock = qty(state.balances.filter((item) => item.part_id === part.id).reduce((sum, item) => sum + item.quantity, 0));
    const coming = ordered.get(part.id) ?? 0;
    const available = stock + coming;
    if (available >= part.min_level) continue;
    const target = part.max_level ?? part.min_level * 2;
    const quantity = roundUp(Math.max(target - available, 0), part.whole_units);
    if (quantity <= 0) continue;
    const supplier = state.suppliers.find((item) => item.id === part.supplier_id);
    rows.push({
      part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit,
      stock, on_order: coming, min_level: part.min_level, max_level: part.max_level, suggested_quantity: qty(quantity),
      supplier_id: supplier?.id ?? null, supplier_name: supplier?.name ?? null,
      supplier_article_number: part.supplier_article_number,
      purchase_price: part.purchase_price === null ? null : part.purchase_price.toFixed(2),
      lead_time_days: part.lead_time_days,
    });
  }
  return rows.sort((a, b) =>
    (a.supplier_name ?? "￿").toUpperCase().localeCompare((b.supplier_name ?? "￿").toUpperCase()) ||
    a.article_number.localeCompare(b.article_number));
}

export function orderResponse(order: PurchaseOrder) {
  return {
    ...order,
    lines: order.lines.map((line) => ({ ...line, unit_price: line.unit_price === null ? null : line.unit_price.toFixed(2) })),
  };
}

export function listOrders(state: State, query: URLSearchParams) {
  const wanted = query.get("status");
  return state.purchaseOrders
    .filter((order) => !wanted || (wanted === "open" ? order.status === "draft" || order.status === "ordered" : order.status === wanted))
    .sort((a, b) => b.number - a.number)
    .slice(0, 200)
    .map(orderResponse);
}

export function orderDetail(state: State, id: string) {
  return orderResponse(getOrder(state, id));
}

function lines(state: State, body: Body): PurchaseOrderLine[] {
  const raw = body.lines;
  if (!Array.isArray(raw) || raw.length === 0) throw unprocessable(ORDER_EMPTY);
  const items = raw as Body[];
  if (new Set(items.map((item) => String(item.part_id))).size !== items.length) throw unprocessable(DUPLICATE_PART);
  return items.map((item) => {
    const part = getPart(state, requiredText(item, "part_id"));
    const quantity = number(item, "quantity", { required: true, gt: 0, places: 3 }) as number;
    checkQuantity(part, quantity);
    const price = number(item, "unit_price", { min: 0, places: 2 });
    return { id: newId(), part_id: part.id, quantity, received_quantity: 0, unit_price: price ?? part.purchase_price };
  });
}

export function createOrder(state: State, userId: string, body: Body) {
  const supplier = getSupplier(state, requiredText(body, "supplier_id"));
  if (supplier.archived_at) throw conflict(SUPPLIER_ARCHIVED);
  const order: PurchaseOrder = {
    id: newId(),
    number: Math.max(0, ...state.purchaseOrders.map((item) => item.number)) + 1,
    supplier_id: supplier.id, status: "draft", note: clean(text(body, "note")), expected_date: dateValue(body, "expected_date"),
    created_by: userId, created_at: nowIso(), ordered_at: null, ordered_by: null, closed_at: null, closed_by: null,
    lines: lines(state, body),
  };
  state.purchaseOrders.push(order);
  return orderResponse(order);
}

export function updateOrder(state: State, id: string, body: Body) {
  const order = getOrder(state, id);
  const fields = Object.keys(body);
  if (order.status !== "draft" && fields.some((field) => field !== "note" && field !== "expected_date")) throw conflict(ORDER_NOT_DRAFT);
  if (has(body, "supplier_id") && body.supplier_id !== null) {
    const supplier = getSupplier(state, requiredText(body, "supplier_id"));
    if (supplier.archived_at) throw conflict(SUPPLIER_ARCHIVED);
    order.supplier_id = supplier.id;
  }
  if (has(body, "note")) order.note = clean(text(body, "note"));
  if (has(body, "expected_date")) order.expected_date = dateValue(body, "expected_date");
  if (has(body, "lines") && body.lines !== null) order.lines = lines(state, body);
  return orderResponse(order);
}

export function changeOrder(state: State, userId: string, id: string, action: string) {
  const order = getOrder(state, id);
  const received = order.lines.some((line) => line.received_quantity > 0);
  let audit: string;
  if (action === "order") {
    if (order.status !== "draft") throw conflict(ORDER_NOT_DRAFT);
    if (!order.lines.length) throw unprocessable(ORDER_EMPTY);
    Object.assign(order, { status: "ordered", ordered_at: nowIso(), ordered_by: userId });
    audit = "purchase_order.ordered";
  } else if (action === "cancel") {
    if (order.status !== "draft" && order.status !== "ordered") throw conflict(ORDER_NOT_ORDERED);
    if (received) throw conflict(ORDER_HAS_RECEIPTS);
    Object.assign(order, { status: "cancelled", closed_at: nowIso(), closed_by: userId });
    audit = "purchase_order.cancelled";
  } else if (action === "close") {
    if (order.status !== "ordered") throw conflict(ORDER_NOT_ORDERED);
    Object.assign(order, { status: "received", closed_at: nowIso(), closed_by: userId });
    audit = "purchase_order.closed";
  } else {
    throw new Fail(404, "Not Found");
  }
  record(state, audit, userId, "purchase_order", order.id, {
    number: order.number, supplier: getSupplier(state, order.supplier_id).name, lines: order.lines.length,
    missing: action === "close"
      ? order.lines.filter((line) => line.received_quantity < line.quantity)
        .map((line) => ({ part_id: line.part_id, quantity: String(qty(line.quantity - line.received_quantity)) }))
      : [],
  });
  return orderResponse(order);
}

/** A receipt on an order line: add to the line and close the order when
 * every line has arrived. */
export function receiveOnLine(state: State, lineId: string, partId: string, quantity: number) {
  const order = state.purchaseOrders.find((item) => item.lines.some((line) => line.id === lineId));
  const line = order?.lines.find((item) => item.id === lineId);
  if (!order || !line) throw notFound("Purchase order line");
  if (order.status !== "ordered") throw conflict(ORDER_NOT_ORDERED);
  if (line.part_id !== partId) throw unprocessable("The purchase order line is for another part");
  line.received_quantity = qty(line.received_quantity + quantity);
  if (order.lines.every((item) => item.received_quantity >= item.quantity)) {
    order.status = "received";
    order.closed_at = nowIso();
  }
}
