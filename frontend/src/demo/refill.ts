// Van levels, planned parts and the pick list: a copy of
// backend/app/workshop/refill_service.py. Refilling itself is ordinary
// transfers.

import { type Body, type State, Fail, conflict, notFound, nowIso, number, qty, requiredText, unprocessable } from "./core.ts";
import { balanceOf, checkQuantity, getLocation, getPart, netQuantities, partDefault, vehicleOf } from "./stock.ts";

const MAX_BELOW_MIN = "The maximum level cannot be below the minimum level";
const MAX_ZERO = "The maximum level must be above zero";
const LOCATION_ARCHIVED = "The location is archived";
const DUPLICATE_PART = "A part can only be planned once per job";
const ORDER_CLOSED = "The work order is completed";

export function levels(state: State, locationId: string) {
  const location = getLocation(state, locationId);
  return state.locationLevels
    .filter((level) => level.location_id === location.id)
    .map((level) => {
      const part = getPart(state, level.part_id);
      const here = balanceOf(state, part.id, location.id);
      const source = partDefault(state, part);
      return {
        part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit,
        min_level: level.min_level, max_level: level.max_level, stock: here,
        refill: here < level.min_level ? qty(level.max_level - here) : 0,
        source_location_id: source.id === location.id ? null : source.id,
        source_stock: balanceOf(state, part.id, source.id),
      };
    })
    .sort((a, b) => Number(a.refill === 0) - Number(b.refill === 0) || a.article_number.toUpperCase().localeCompare(b.article_number.toUpperCase()));
}

export function setLevel(state: State, locationId: string, partId: string, body: Body) {
  const location = getLocation(state, locationId);
  const part = getPart(state, partId);
  const minLevel = number(body, "min_level", { min: 0, places: 3 });
  const maxLevel = number(body, "max_level", { min: 0, places: 3 });
  const index = state.locationLevels.findIndex((level) => level.location_id === location.id && level.part_id === part.id);
  if (minLevel === null && maxLevel === null) {
    if (index >= 0) state.locationLevels.splice(index, 1);
  } else {
    if (location.archived_at) throw unprocessable(LOCATION_ARCHIVED);
    const minimum = minLevel ?? 0;
    const maximum = maxLevel ?? minimum;
    if (maximum <= 0) throw unprocessable(MAX_ZERO);
    if (maximum < minimum) throw unprocessable(MAX_BELOW_MIN);
    checkQuantity(part, minimum);
    checkQuantity(part, maximum);
    const level = { location_id: location.id, part_id: part.id, min_level: minimum, max_level: maximum };
    if (index >= 0) state.locationLevels[index] = level;
    else state.locationLevels.push(level);
  }
  return levels(state, location.id);
}

function getOrder(state: State, id: string) {
  const order = state.workOrders.find((item) => item.id === id);
  if (!order) throw notFound("Work order");
  return order;
}

export function plannedParts(state: State, orderId: string) {
  const order = getOrder(state, orderId);
  const used = netQuantities(state, order.id);
  return state.plannedParts
    .filter((line) => line.work_order_id === order.id)
    .map((line) => {
      const part = getPart(state, line.part_id);
      return {
        part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit,
        quantity: line.quantity, on_job: used.get(part.id) ?? 0, created_at: line.created_at,
      };
    })
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.article_number.localeCompare(b.article_number))
    .map(({ created_at: _created, ...row }) => row);
}

export function replacePlannedParts(state: State, orderId: string, body: Body) {
  const order = getOrder(state, orderId);
  if (order.status === "completed" || order.status === "invoiced") throw conflict(ORDER_CLOSED);
  const lines = Array.isArray(body.lines) ? (body.lines as Body[]) : [];
  if (lines.length > 100) throw unprocessable("At most 100 parts can be planned");
  if (new Set(lines.map((line) => String(line.part_id))).size !== lines.length) throw unprocessable(DUPLICATE_PART);
  const stamp = nowIso();
  const next = lines.map((line) => {
    const part = getPart(state, requiredText(line, "part_id"));
    const quantity = number(line, "quantity", { required: true, gt: 0, places: 3 }) as number;
    checkQuantity(part, quantity);
    return { work_order_id: order.id, part_id: part.id, quantity, created_at: stamp };
  });
  state.plannedParts = [...state.plannedParts.filter((line) => line.work_order_id !== order.id), ...next];
  return plannedParts(state, order.id);
}

export function pickList(state: State, query: URLSearchParams) {
  const day = query.get("date");
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new Fail(422, [{ loc: ["query", "date"], msg: "Field required", type: "missing" }]);
  }
  const orders = state.workOrders
    .filter((order) => order.planned_date === day && order.status !== "completed" && order.status !== "invoiced")
    .sort((a, b) => a.order_number.localeCompare(b.order_number));
  const result = [];
  for (const order of orders) {
    const planned = state.plannedParts.filter((line) => line.work_order_id === order.id);
    if (!planned.length) continue;
    const van = order.assigned_to ? vehicleOf(state, order.assigned_to) : undefined;
    const used = netQuantities(state, order.id);
    const machine = state.machines.find((item) => item.id === order.machine_id);
    const customer = machine ? state.customers.find((item) => item.id === machine.customer_id) : undefined;
    const lines = planned
      .map((line) => ({ line, part: getPart(state, line.part_id) }))
      .sort((a, b) => a.part.article_number.toUpperCase().localeCompare(b.part.article_number.toUpperCase()))
      .map(({ line, part }) => {
        const source = partDefault(state, part);
        const onJob = used.get(part.id) ?? 0;
        const inVan = van ? balanceOf(state, part.id, van.id) : null;
        return {
          part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit,
          planned: line.quantity, on_job: onJob,
          to_pick: qty(Math.max(0, line.quantity - onJob - Math.max(inVan ?? 0, 0))),
          van_stock: inVan, source_location_id: source.id, source_stock: balanceOf(state, part.id, source.id),
        };
      });
    result.push({
      work_order_id: order.id, order_number: order.order_number, description: order.description,
      customer_name: customer?.name ?? null, assigned_to: order.assigned_to, van_location_id: van?.id ?? null, lines,
    });
  }
  return result;
}
