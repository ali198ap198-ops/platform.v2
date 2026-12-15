// Locations, the stock ledger, batches and serial numbers, and the stock
// documents (withdrawals, receipts, returns, transfers): a copy of
// backend/app/workshop/{locations_service,ledger,lots,lots_service,stock_service}.py.

import { can } from "../shared/roles.ts";
import {
  Fail,
  forbiddenCharacter,
  type Body,
  type Location,
  type LocationKind,
  type Lot,
  type Movement,
  type MovementKind,
  type Part,
  type State,
  type WorkOrder,
  conflict,
  dateValue,
  has,
  invalid,
  isWhole,
  newId,
  normalized,
  notFound,
  nowIso,
  oneOf,
  qty,
  quantity,
  quantityText,
  record,
  requiredText,
  text,
  today,
  unprocessable,
} from "./core.ts";
import { receiveOnLine } from "./purchasing.ts";

export const MAX_QUANTITY = 999_999_999.999;
export const WORK_ORDER_CLOSED = "The work order is completed. Reopen it first.";
export const WHOLE_UNITS_ONLY = "The part is counted in whole units";
export const LOCATION_ARCHIVED = "The location is archived";
const SERIAL_ALREADY_THERE = "The serial number is already at the location";

// -------------------------
// Locations
// -------------------------

const PARENT_KINDS: Record<LocationKind, LocationKind[]> = {
  warehouse: [],
  vehicle: [],
  zone: ["warehouse"],
  shelf: ["warehouse", "zone"],
  bin: ["shelf"],
};
const PARENT_RULES: Record<LocationKind, string> = {
  warehouse: "A warehouse is not placed in another location",
  vehicle: "A vehicle is not placed in another location",
  zone: "A zone must be in a warehouse",
  shelf: "A shelf must be in a warehouse or a zone",
  bin: "A bin must be on a shelf",
};
const CODE_EXISTS = "Location code already exists";
const TECHNICIAN_HAS_VAN = "The technician already has a vehicle";
const NOT_A_TECHNICIAN = "The vehicle's technician must be an active user in your company who works on jobs";
const TECHNICIAN_ONLY_FOR_VEHICLES = "Only a vehicle has a technician";
export const LOCATION_BEING_COUNTED =
  "The location is being counted in an open stock count. Approve or cancel the count first.";

export function getLocation(state: State, id: string): Location {
  const location = state.locations.find((item) => item.id === id);
  if (!location) throw notFound("Location");
  return location;
}

export function activeLocation(state: State, id: string): Location {
  const location = getLocation(state, id);
  if (location.archived_at) throw conflict(LOCATION_ARCHIVED);
  return location;
}

export function defaultLocation(state: State): Location {
  let location = state.locations.find((item) => item.is_default);
  if (!location) {
    location = {
      id: newId(), kind: "warehouse", code: "HUVUDLAGER", name: "Huvudlager", parent_id: null,
      technician_id: null, is_default: true, created_by: null, created_at: nowIso(), archived_at: null, archived_by: null,
    };
    state.locations.push(location);
  }
  return location;
}

export function vehicleOf(state: State, userId: string): Location | undefined {
  return state.locations.find((item) => item.technician_id === userId && !item.archived_at);
}

export function partDefault(state: State, part: Part): Location {
  if (part.default_location_id) {
    const location = getLocation(state, part.default_location_id);
    if (!location.archived_at) return location;
  }
  return defaultLocation(state);
}

/** A withdrawal's or return's location: given, else the user's van, else
 * the part's, else the company's. */
export function locationForTaking(state: State, userId: string, part: Part, locationId: string | null): Location {
  if (locationId) return activeLocation(state, locationId);
  return vehicleOf(state, userId) ?? partDefault(state, part);
}

/** A receipt's or count's location: given, else the part's, else the company's. */
export function locationForPart(state: State, part: Part, locationId: string | null): Location {
  if (locationId) return activeLocation(state, locationId);
  return partDefault(state, part);
}

export function pathNames(state: State): Map<string, string> {
  const byId = new Map(state.locations.map((location) => [location.id, location]));
  const paths = new Map<string, string>();
  for (const location of state.locations) {
    const names: string[] = [];
    let current: Location | undefined = location;
    while (current) {
      names.push(current.name);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
    paths.set(location.id, names.reverse().join(" › "));
  }
  return paths;
}

export function locationResponse(state: State, location: Location, paths = pathNames(state)) {
  return {
    id: location.id,
    kind: location.kind,
    code: location.code,
    name: location.name,
    path: paths.get(location.id) ?? location.name,
    parent_id: location.parent_id,
    technician_id: location.technician_id,
    is_default: location.is_default,
    created_at: location.created_at,
    archived_at: location.archived_at,
  };
}

export function listLocations(state: State) {
  defaultLocation(state);
  const paths = pathNames(state);
  const order = (location: Location) => `${location.kind}\u0000${location.code}`;
  return [...state.locations]
    .sort((a, b) => order(a).localeCompare(order(b)))
    .map((location) => locationResponse(state, location, paths));
}

function checkParent(state: State, kind: LocationKind, parentId: string | null) {
  const allowed = PARENT_KINDS[kind];
  if (!parentId) {
    if (allowed.length) throw unprocessable(PARENT_RULES[kind]);
    return;
  }
  if (!allowed.length) throw unprocessable(PARENT_RULES[kind]);
  const parent = getLocation(state, parentId);
  if (!allowed.includes(parent.kind)) throw unprocessable(PARENT_RULES[kind]);
  if (parent.archived_at) throw conflict("The parent location is archived");
}

function checkTechnician(state: State, userId: string) {
  const user = state.users.find((item) => item.id === userId);
  if (!user || !user.is_active || !can(user.role, "work_on_jobs")) throw unprocessable(NOT_A_TECHNICIAN);
}

function checkUnique(state: State, location: Location) {
  if (state.locations.some((other) => other.id !== location.id && !other.archived_at && other.code === location.code)) {
    throw conflict(CODE_EXISTS);
  }
  if (location.technician_id && state.locations.some(
    (other) => other.id !== location.id && !other.archived_at && other.technician_id === location.technician_id,
  )) {
    throw conflict(TECHNICIAN_HAS_VAN);
  }
}

const KINDS: LocationKind[] = ["warehouse", "zone", "shelf", "bin", "vehicle"];

// LocationCode: trimmed, upper case, 1-30 characters; LocationName: trimmed,
// 1-100 (schemas.py).
function locationCode(body: Body, required: boolean): string | null {
  const raw = required ? requiredText(body, "code") : text(body, "code");
  if (raw === null) return null;
  const value = raw.trim().toUpperCase();
  if (!value) throw invalid("code", "String should have at least 1 character");
  if (value.length > 30) throw invalid("code", "String should have at most 30 characters");
  const found = forbiddenCharacter(value);
  if (found) throw invalid("code", `Value error, Code must not contain tabs, line breaks, invisible characters or special spaces (found ${found})`);
  return value;
}

function locationName(body: Body, required: boolean): string | null {
  const raw = required ? requiredText(body, "name") : text(body, "name");
  if (raw === null) return null;
  const value = raw.trim();
  if (!value) throw invalid("name", "String should have at least 1 character");
  if (value.length > 100) throw invalid("name", "String should have at most 100 characters");
  const found = forbiddenCharacter(value);
  if (found) throw invalid("name", `Value error, Name must not contain tabs, line breaks, invisible characters or special spaces (found ${found})`);
  return value;
}

export function createLocation(state: State, userId: string, body: Body) {
  const kind = oneOf(body, "kind", KINDS);
  const code = locationCode(body, true) as string;
  const name = locationName(body, true) as string;
  const parentId = text(body, "parent_id");
  const technicianId = text(body, "technician_id");
  checkParent(state, kind, parentId);
  if (kind === "vehicle") {
    if (!technicianId) throw unprocessable(NOT_A_TECHNICIAN);
    checkTechnician(state, technicianId);
  } else if (technicianId) {
    throw unprocessable(TECHNICIAN_ONLY_FOR_VEHICLES);
  }
  const location: Location = {
    id: newId(), kind, code, name, parent_id: parentId, technician_id: technicianId, is_default: false,
    created_by: userId, created_at: nowIso(), archived_at: null, archived_by: null,
  };
  checkUnique(state, location);
  state.locations.push(location);
  return locationResponse(state, location);
}

export function updateLocation(state: State, id: string, body: Body) {
  const location = getLocation(state, id);
  if (location.archived_at) throw conflict(LOCATION_ARCHIVED);
  const changed = { ...location };
  if (has(body, "parent_id")) {
    const parentId = text(body, "parent_id");
    checkParent(state, location.kind, parentId);
    changed.parent_id = parentId;
  }
  if (has(body, "technician_id")) {
    if (location.kind !== "vehicle") throw unprocessable(TECHNICIAN_ONLY_FOR_VEHICLES);
    const technicianId = text(body, "technician_id");
    if (!technicianId) throw unprocessable(NOT_A_TECHNICIAN);
    checkTechnician(state, technicianId);
    changed.technician_id = technicianId;
  }
  const code = locationCode(body, false);
  if (code) changed.code = code;
  const name = locationName(body, false);
  if (name) changed.name = name;
  checkUnique(state, changed);
  Object.assign(location, changed);
  return locationResponse(state, location);
}

export function makeDefault(state: State, id: string) {
  const location = getLocation(state, id);
  if (location.archived_at) throw conflict(LOCATION_ARCHIVED);
  if (location.kind === "vehicle") throw unprocessable("A vehicle cannot be the default location");
  for (const other of state.locations) other.is_default = other.id === location.id;
  return locationResponse(state, location);
}

export function locationInOpenCount(state: State, locationId: string): boolean {
  const open = new Set(state.counts.filter((count) => count.status === "counting" || count.status === "review").map((count) => count.id));
  return (
    state.countLines.some((line) => open.has(line.count_id) && line.location_id === locationId) ||
    state.countUnknowns.some((unknown) => open.has(unknown.count_id) && unknown.location_id === locationId && !unknown.resolution)
  );
}

export function archiveLocation(state: State, userId: string, id: string) {
  const location = getLocation(state, id);
  if (location.archived_at) throw conflict(LOCATION_ARCHIVED);
  if (location.is_default) {
    throw conflict("The default location cannot be archived. Make another location the default first.");
  }
  if (state.locations.some((other) => other.parent_id === location.id && !other.archived_at)) {
    throw conflict("The location has active locations in it. Archive them first.");
  }
  const balances = state.balances.filter((balance) => balance.location_id === location.id);
  if (balances.some((balance) => balance.quantity !== 0)) throw conflict("The location still holds stock. Move or count it first.");
  if (balances.some((balance) => balance.needs_count)) {
    throw conflict("The location has stock flagged for a count. Count it first.");
  }
  if (locationInOpenCount(state, location.id)) throw conflict(LOCATION_BEING_COUNTED);
  location.archived_at = nowIso();
  location.archived_by = userId;
  return locationResponse(state, location);
}

export function balanceResponse(balance: State["balances"][number]) {
  return { ...balance };
}

export function listBalances(state: State, query: URLSearchParams) {
  const locationId = query.get("location_id");
  const partId = query.get("part_id");
  const flagged = query.get("flagged") === "true";
  if (locationId) getLocation(state, locationId);
  return state.balances
    .filter((balance) => balance.quantity !== 0 || balance.needs_count)
    .filter((balance) => !locationId || balance.location_id === locationId)
    .filter((balance) => !partId || balance.part_id === partId)
    .filter((balance) => !flagged || balance.needs_count)
    .sort((a, b) => `${a.location_id}${a.part_id}`.localeCompare(`${b.location_id}${b.part_id}`))
    .map(balanceResponse);
}

// -------------------------
// The ledger
// -------------------------

export function getPart(state: State, id: string): Part {
  const part = state.parts.find((item) => item.id === id);
  if (!part) throw notFound("Part");
  return part;
}

export function balanceOf(state: State, partId: string, locationId: string): number {
  return state.balances.find((item) => item.part_id === partId && item.location_id === locationId)?.quantity ?? 0;
}

export function lotBalance(state: State, partId: string, locationId: string, lotId: string): number {
  return state.lotBalances.find(
    (item) => item.part_id === partId && item.location_id === locationId && item.lot_id === lotId,
  )?.quantity ?? 0;
}

type Refs = Partial<Pick<Movement,
  "receipt_id" | "withdrawal_id" | "return_id" | "transfer_id" | "reconciliation_id" | "tracking_change_id" | "stock_count_id"
>>;

/** One ledger row; the balance (and the lot's) follow, as the backend's
 * trigger keeps them. Returns the location's new balance. */
export function post(
  state: State,
  values: { part_id: string; location_id: string; kind: MovementKind; quantity: number; user_id: string | null; lot_id?: string | null } & Refs,
): number {
  const location = state.locations.find((item) => item.id === values.location_id);
  if (location?.archived_at) throw conflict(LOCATION_ARCHIVED);
  const part = getPart(state, values.part_id);
  const lotId = values.lot_id ?? null;
  const at = nowIso();
  let lotNegative = false;
  if (lotId) {
    let lot = state.lotBalances.find(
      (item) => item.part_id === part.id && item.location_id === values.location_id && item.lot_id === lotId,
    );
    if (!lot) {
      lot = { part_id: part.id, location_id: values.location_id, lot_id: lotId, quantity: 0 };
      state.lotBalances.push(lot);
    }
    lot.quantity = qty(lot.quantity + values.quantity);
    if (part.tracking === "serial" && lot.quantity > 1) throw conflict(SERIAL_ALREADY_THERE);
    lotNegative = lot.quantity < 0;
  }
  let balance = state.balances.find((item) => item.part_id === part.id && item.location_id === values.location_id);
  if (!balance) {
    balance = { part_id: part.id, location_id: values.location_id, quantity: 0, needs_count: false, updated_at: at };
    state.balances.push(balance);
  }
  balance.quantity = qty(balance.quantity + values.quantity);
  balance.needs_count = balance.needs_count || balance.quantity < 0 || lotNegative;
  balance.updated_at = at;
  state.sequence += 1;
  state.movements.push({
    id: newId(),
    sequence: state.sequence,
    part_id: part.id,
    location_id: values.location_id,
    kind: values.kind,
    quantity: qty(values.quantity),
    balance_after: balance.quantity,
    user_id: values.user_id,
    receipt_id: values.receipt_id ?? null,
    withdrawal_id: values.withdrawal_id ?? null,
    return_id: values.return_id ?? null,
    transfer_id: values.transfer_id ?? null,
    reconciliation_id: values.reconciliation_id ?? null,
    tracking_change_id: values.tracking_change_id ?? null,
    stock_count_id: values.stock_count_id ?? null,
    lot_id: lotId,
    created_at: at,
  });
  return balance.quantity;
}

/** An approved count: the stock is known again, unless a lot there is
 * still below zero. */
export function clearCountFlag(state: State, partId: string, locationId: string) {
  if (state.lotBalances.some((item) => item.part_id === partId && item.location_id === locationId && item.quantity < 0)) return;
  const balance = state.balances.find((item) => item.part_id === partId && item.location_id === locationId);
  if (balance) balance.needs_count = false;
}

export function checkQuantity(part: Part, value: number) {
  if (part.whole_units && !isWhole(value)) throw unprocessable(WHOLE_UNITS_ONLY);
}

// -------------------------
// Batches and serial numbers
// -------------------------

const NOT_TRACKED = "The part is not tracked per batch or serial number";
const SERIALS_REQUIRED = "Give the serial number of every unit";
const BATCH_REQUIRED = "Give the batch number: no batch of the part within its best-before date is in stock at the location";
export const SERIAL_IS_ONE_UNIT = "A serial number is one unit";
export const LOT_REQUIRED_FOR_COUNT = "Give the batch or serial number counted";
export { NOT_TRACKED };

export type LotLine = { number: string; quantity: number; best_before: string | null };

export function isTracked(part: Part) {
  return part.tracking !== "none";
}

export function findLot(state: State, partId: string, value: string): Lot | undefined {
  const key = normalized(value);
  return state.lots.find((lot) => lot.part_id === partId && normalized(lot.number) === key);
}

export function getOrCreateLot(
  state: State, part: Part, value: string, bestBefore: string | null, userId: string, requireBestBefore: boolean,
): Lot {
  const lot = findLot(state, part.id, value);
  if (lot) {
    if (bestBefore) {
      if (!lot.best_before) lot.best_before = bestBefore;
      else if (lot.best_before !== bestBefore) throw conflict(`${lot.number} already has the best-before date ${lot.best_before}`);
    }
    return lot;
  }
  if (!bestBefore && requireBestBefore) throw unprocessable(`Give the best-before date of ${value}`);
  const created: Lot = { id: newId(), part_id: part.id, number: value.trim(), best_before: bestBefore, created_by: userId, created_at: nowIso() };
  state.lots.push(created);
  return created;
}

/** The lot lines of a request ({number, quantity, best_before}). */
export function lotLines(body: Body, field = "lots", total?: number): LotLine[] | null {
  const raw = body[field];
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0) throw invalid(field, "List should have at least 1 item after validation");
  const lines = raw.map((item, index) => {
    const line = (item ?? {}) as Body;
    const value = requiredText(line, "number", 100).trim();
    if (!value) throw invalid(`${field}.${index}.number`, "String should have at least 1 character");
    const found = forbiddenCharacter(value);
    if (found) {
      throw invalid(`${field}.${index}.number`, `Value error, Batch or serial number must not contain tabs, line breaks, invisible characters or special spaces (found ${found})`);
    }
    return {
      number: value,
      quantity: has(line, "quantity") ? quantity(line, "quantity") : 1,
      best_before: dateValue(line, "best_before"),
    };
  });
  if (total !== undefined && qty(lines.reduce((sum, line) => sum + line.quantity, 0)) !== qty(total)) {
    throw invalid(field, "Value error, The quantities of the batches or serial numbers must add up to the quantity");
  }
  return lines;
}

function fefo(a: Lot, b: Lot): number {
  if (a.best_before !== b.best_before) {
    if (!a.best_before) return 1;
    if (!b.best_before) return -1;
    return a.best_before.localeCompare(b.best_before);
  }
  return a.created_at.localeCompare(b.created_at) || normalized(a.number).localeCompare(normalized(b.number));
}

function allocateFefo(state: State, part: Part, locationId: string, amount: number): [Lot, number][] {
  const day = today();
  const rows = state.lotBalances
    .filter((item) => item.part_id === part.id && item.location_id === locationId && item.quantity > 0)
    .map((item) => [state.lots.find((lot) => lot.id === item.lot_id) as Lot, item.quantity] as [Lot, number])
    .filter(([lot]) => !lot.best_before || lot.best_before >= day)
    .sort(([a], [b]) => fefo(a, b));
  if (!rows.length) throw conflict(BATCH_REQUIRED);
  const picked: [Lot, number][] = [];
  let remaining = amount;
  for (const [lot, available] of rows) {
    if (remaining <= 0) break;
    const take = Math.min(available, remaining);
    picked.push([lot, take]);
    remaining = qty(remaining - take);
  }
  if (remaining > 0) {
    const last = picked[picked.length - 1] as [Lot, number];
    last[1] = qty(last[1] + remaining);
  }
  return picked;
}

export function resolveLines(state: State, part: Part, lines: LotLine[], userId: string, requireBestBefore = false): [Lot, number][] {
  if (!isTracked(part)) throw unprocessable(NOT_TRACKED);
  const seen = new Set<string>();
  return lines.map((line) => {
    if (part.tracking === "serial" && line.quantity !== 1) throw unprocessable(SERIAL_IS_ONE_UNIT);
    checkQuantity(part, line.quantity);
    const lot = getOrCreateLot(state, part, line.number, line.best_before, userId, requireBestBefore && part.tracks_best_before);
    if (seen.has(lot.id)) throw unprocessable(`${lot.number} is listed twice`);
    seen.add(lot.id);
    return [lot, line.quantity];
  });
}

function lotsForTaking(state: State, part: Part, locationId: string, amount: number, lines: LotLine[] | null, userId: string): [Lot | null, number][] {
  if (lines) return resolveLines(state, part, lines, userId);
  if (!isTracked(part)) return [[null, amount]];
  if (part.tracking === "serial") throw unprocessable(SERIALS_REQUIRED);
  return allocateFefo(state, part, locationId, amount);
}

function lotTotal(state: State, lotId: string): number {
  return qty(state.lotBalances.filter((item) => item.lot_id === lotId).reduce((sum, item) => sum + item.quantity, 0));
}

function lotsForReceiving(state: State, part: Part, amount: number, lines: LotLine[] | null, userId: string): [Lot | null, number][] {
  if (!isTracked(part)) {
    if (lines) throw unprocessable(NOT_TRACKED);
    return [[null, amount]];
  }
  if (!lines) throw unprocessable(part.tracking === "serial" ? SERIALS_REQUIRED : "Give the batch number of the goods");
  const resolved = resolveLines(state, part, lines, userId, true);
  if (part.tracking === "serial") {
    for (const [lot] of resolved) if (lotTotal(state, lot.id) > 0) throw conflict(`Serial number ${lot.number} is already in stock`);
  }
  return resolved;
}

/** The lots a document moved, from its ledger rows (positive). */
export function documentLots(state: State, column: keyof Refs, id: string, sign: 1 | -1) {
  const rows = new Map<string, number>();
  for (const movement of state.movements) {
    if (movement[column] !== id || !movement.lot_id) continue;
    if (column === "transfer_id" && movement.kind !== "transfer_in") continue;
    rows.set(movement.lot_id, qty((rows.get(movement.lot_id) ?? 0) + sign * movement.quantity));
  }
  return [...rows].map(([lotId, amount]) => {
    const lot = state.lots.find((item) => item.id === lotId) as Lot;
    return { lot_id: lotId, number: lot.number, best_before: lot.best_before, quantity: amount };
  }).sort((a, b) => a.number.localeCompare(b.number));
}

export function lotResponses(state: State, found: Lot[], includeEmpty: boolean) {
  const codes = new Map(state.locations.map((location) => [location.id, location.code]));
  const rows = [];
  for (const lot of found) {
    const at = state.lotBalances
      .filter((item) => item.lot_id === lot.id && item.quantity !== 0)
      .map((item) => ({ location_id: item.location_id, location_code: codes.get(item.location_id) ?? "", quantity: item.quantity }))
      .sort((a, b) => a.location_code.localeCompare(b.location_code));
    if (!includeEmpty && !at.length) continue;
    const part = getPart(state, lot.part_id);
    rows.push({
      id: lot.id, part_id: lot.part_id, article_number: part.article_number, part_name: part.name, number: lot.number,
      best_before: lot.best_before, created_at: lot.created_at,
      quantity: qty(at.reduce((sum, item) => sum + item.quantity, 0)), balances: at,
    });
  }
  return rows;
}

export function partLots(state: State, partId: string, includeEmpty: boolean) {
  getPart(state, partId);
  return lotResponses(state, state.lots.filter((lot) => lot.part_id === partId).sort(fefo), includeEmpty);
}

export function searchLots(state: State, query: URLSearchParams) {
  const value = query.get("number");
  const expiresBefore = query.get("expires_before");
  const limit = Number(query.get("limit") ?? 100);
  let found = state.lots;
  const search = query.get("q");
  if (value !== null) found = found.filter((lot) => normalized(lot.number) === normalized(value));
  if (search !== null) {
    if (search.trim().length < 2) throw new Fail(422, [{ loc: ["query", "q"], msg: "String should have at least 2 characters", type: "string_too_short" }]);
    found = found.filter((lot) => normalized(lot.number).includes(normalized(search)));
  }
  if (expiresBefore) found = found.filter((lot) => lot.best_before !== null && lot.best_before <= expiresBefore && lotTotal(state, lot.id) > 0);
  const most = search !== null ? Math.min(limit, 20) : limit;
  return lotResponses(state, [...found].sort(fefo).slice(0, most), value !== null || search !== null);
}

/** Where a batch or serial number came from and which jobs, customers and
 * machines it went to (lots_service.trace). */
export function traceLot(state: State, lotId: string) {
  const lot = state.lots.find((item) => item.id === lotId);
  if (!lot) throw notFound("Lot");
  const events = state.movements
    .filter((movement) => movement.lot_id === lot.id)
    .sort((a, b) => a.sequence - b.sequence)
    .map((movement) => {
      const place = state.locations.find((item) => item.id === movement.location_id);
      const orderId =
        state.withdrawals.find((item) => item.id === movement.withdrawal_id)?.work_order_id ??
        state.returns.find((item) => item.id === movement.return_id)?.work_order_id ?? null;
      const order = orderId ? state.workOrders.find((item) => item.id === orderId) : undefined;
      const machine = order?.machine_id ? state.machines.find((item) => item.id === order.machine_id) : undefined;
      const customer = machine ? state.customers.find((item) => item.id === machine.customer_id) : undefined;
      return {
        id: movement.id, created_at: movement.created_at, kind: movement.kind, quantity: movement.quantity,
        location_id: movement.location_id, location_code: place?.code ?? "", location_name: place?.name ?? "",
        user_id: movement.user_id,
        reference: movement.receipt_id ? state.receipts.find((item) => item.id === movement.receipt_id)?.reference ?? null : null,
        work_order_id: order?.id ?? null, order_number: order?.order_number ?? null, order_status: order?.status ?? null,
        customer_name: customer?.name ?? null, machine_number: machine?.machine_number ?? null, machine_model: machine?.model ?? null,
      };
    });
  return { lot: lotResponses(state, [lot], true)[0], events };
}

export function updateLot(state: State, userId: string, lotId: string, body: Body) {
  const lot = state.lots.find((item) => item.id === lotId);
  if (!lot) throw notFound("Lot");
  const part = getPart(state, lot.part_id);
  const bestBefore = dateValue(body, "best_before");
  if (lot.best_before !== bestBefore) {
    record(state, "stock_lot.changed", userId, "stock_lot", lot.id, {
      article_number: part.article_number, lot: lot.number, best_before_from: lot.best_before, best_before_to: bestBefore,
    });
    lot.best_before = bestBefore;
  }
  return lotResponses(state, [lot], true)[0];
}

// -------------------------
// Stock documents
// -------------------------

function checkRoom(current: number, amount: number) {
  if (current > MAX_QUANTITY - amount) throw conflict("Stock would exceed the maximum quantity");
}

export function getOpenOrder(state: State, id: string) {
  const order = state.workOrders.find((item) => item.id === id);
  if (!order) throw notFound("Work order");
  if (order.status === "completed" || order.status === "invoiced") throw conflict(WORK_ORDER_CLOSED);
  return order;
}

export function withdrawalResponse(state: State, withdrawal: State["withdrawals"][number]) {
  return { ...withdrawal, lots: documentLots(state, "withdrawal_id", withdrawal.id, -1) };
}

// Material that is not on a customer's job goes on one standing order per
// purpose, which is never completed or invoiced (common.py internal_order).
export const INTERNAL_ORDERS: Record<string, [string, string]> = {
  internal: ["INTERN", "Intern verkstad – förbrukningsmaterial"],
  warranty: ["GARANTI", "Garanti/reklamation – material"],
};
export const INTERNAL_ORDER_NUMBERS = new Set(Object.values(INTERNAL_ORDERS).map(([number]) => number));

function internalOrder(state: State, purpose: string): WorkOrder {
  const [number, description] = INTERNAL_ORDERS[purpose]!;
  const existing = state.workOrders.find((order) => order.order_number === number);
  if (existing) {
    if (existing.status === "completed" || existing.status === "invoiced") existing.status = "open";
    return existing;
  }
  const order: WorkOrder = {
    id: newId(), order_number: number, description, status: "open", created_at: nowIso(), machine_id: null,
    assigned_to: null, work_text: null, work_text_edited_at: null, work_text_edited_by: null, priority: "normal",
    planned_date: null, billed_hours: null, hourly_rate: null, completed_at: null, completed_by: null,
    invoiced_at: null, invoiced_by: null,
  };
  state.workOrders.push(order);
  return order;
}

export function createWithdrawal(state: State, userId: string, body: Body) {
  const purpose = body.purpose ?? "work_order";
  if (typeof purpose !== "string" || !(purpose === "work_order" || purpose in INTERNAL_ORDERS)) {
    throw unprocessable("Input should be 'work_order', 'warranty' or 'internal'");
  }
  if (purpose === "work_order" && !body.work_order_id) throw unprocessable("Choose a work order");
  const part = getPart(state, requiredText(body, "part_id"));
  const amount = quantity(body, "quantity");
  const lines = lotLines(body, "lots", amount);
  checkQuantity(part, amount);
  const order = purpose === "work_order" ? getOpenOrder(state, requiredText(body, "work_order_id")) : internalOrder(state, purpose);
  const location = locationForTaking(state, userId, part, text(body, "location_id"));
  const available = Math.max(0, balanceOf(state, part.id, location.id));
  const shortfall = qty(Math.max(0, amount - available));
  const taken = lotsForTaking(state, part, location.id, amount, lines, userId);
  const withdrawal = {
    id: newId(), part_id: part.id, work_order_id: order.id, user_id: userId, quantity: amount,
    location_id: location.id, shortfall, created_at: nowIso(),
  };
  state.withdrawals.push(withdrawal);
  for (const [lot, taking] of taken) {
    post(state, { part_id: part.id, location_id: location.id, kind: "withdrawal", quantity: -taking, user_id: userId, withdrawal_id: withdrawal.id, lot_id: lot?.id });
  }
  return withdrawalResponse(state, withdrawal);
}

export function receiptResponse(state: State, receipt: State["receipts"][number]) {
  const { idempotency_key: _key, ...rest } = receipt;
  return { ...rest, lots: documentLots(state, "receipt_id", receipt.id, 1) };
}

export function createReceipt(state: State, userId: string, key: string, body: Body) {
  const part = getPart(state, requiredText(body, "part_id"));
  const amount = quantity(body, "quantity");
  const lines = lotLines(body, "lots", amount);
  const existing = state.receipts.find((item) => item.idempotency_key === key);
  if (existing) {
    if (existing.part_id === part.id && existing.quantity === amount && existing.user_id === userId) {
      return { status: 200, body: receiptResponse(state, existing) };
    }
    throw conflict("Idempotency-Key has already been used for a different receipt");
  }
  checkQuantity(part, amount);
  const workOrderId = text(body, "work_order_id");
  const order = workOrderId ? getOpenOrder(state, workOrderId) : null;
  const location = locationForPart(state, part, text(body, "location_id"));
  checkRoom(balanceOf(state, part.id, location.id), amount);
  const received = lotsForReceiving(state, part, amount, lines, userId);
  const lineId = text(body, "purchase_order_line_id");
  const receipt = {
    id: newId(), part_id: part.id, user_id: userId, quantity: amount, reference: text(body, "reference", { max: 255 }),
    location_id: location.id, work_order_id: order?.id ?? null, purchase_order_line_id: lineId,
    idempotency_key: key, created_at: nowIso(),
  };
  if (lineId) receiveOnLine(state, lineId, part.id, amount);
  state.receipts.push(receipt);
  for (const [lot, amountIn] of received) {
    post(state, { part_id: part.id, location_id: location.id, kind: "receipt", quantity: amountIn, user_id: userId, receipt_id: receipt.id, lot_id: lot?.id });
  }
  if (order) {
    const withdrawal = {
      id: newId(), part_id: part.id, work_order_id: order.id, user_id: userId, quantity: amount,
      location_id: location.id, shortfall: 0, created_at: nowIso(),
    };
    state.withdrawals.push(withdrawal);
    for (const [lot, amountOut] of received) {
      post(state, { part_id: part.id, location_id: location.id, kind: "withdrawal", quantity: -amountOut, user_id: userId, withdrawal_id: withdrawal.id, lot_id: lot?.id });
    }
  }
  return { status: 201, body: receiptResponse(state, receipt) };
}

/** Part id -> withdrawn minus returned on the work order. */
export function netQuantities(state: State, workOrderId: string): Map<string, number> {
  const net = new Map<string, number>();
  for (const item of state.withdrawals) {
    if (item.work_order_id === workOrderId) net.set(item.part_id, qty((net.get(item.part_id) ?? 0) + item.quantity));
  }
  for (const item of state.returns) {
    if (item.work_order_id === workOrderId) net.set(item.part_id, qty((net.get(item.part_id) ?? 0) - item.quantity));
  }
  return net;
}

/** "part|lot" -> withdrawn minus returned on the work order. */
export function netLotQuantities(state: State, workOrderId: string): Map<string, number> {
  const withdrawals = new Set(state.withdrawals.filter((item) => item.work_order_id === workOrderId).map((item) => item.id));
  const returns = new Set(state.returns.filter((item) => item.work_order_id === workOrderId).map((item) => item.id));
  const net = new Map<string, number>();
  for (const movement of state.movements) {
    if (!movement.lot_id) continue;
    if (!(movement.withdrawal_id && withdrawals.has(movement.withdrawal_id)) && !(movement.return_id && returns.has(movement.return_id))) continue;
    const key = `${movement.part_id}|${movement.lot_id}`;
    net.set(key, qty((net.get(key) ?? 0) - movement.quantity));
  }
  return net;
}

export function returnResponse(state: State, item: State["returns"][number]) {
  return { ...item, lots: documentLots(state, "return_id", item.id, 1) };
}

export function createReturn(state: State, userId: string, body: Body) {
  const order = getOpenOrder(state, requiredText(body, "work_order_id"));
  const part = getPart(state, requiredText(body, "part_id"));
  const amount = quantity(body, "quantity");
  const lines = lotLines(body, "lots", amount);
  checkQuantity(part, amount);
  const onOrder = netQuantities(state, order.id).get(part.id) ?? 0;
  if (amount > onOrder) throw conflict(`Only ${quantityText(onOrder)} of this part is on the work order`);
  const location = locationForTaking(state, userId, part, text(body, "location_id"));
  checkRoom(balanceOf(state, part.id, location.id), amount);
  let putBack: [Lot | null, number][];
  if (!isTracked(part)) {
    if (lines) throw unprocessable(NOT_TRACKED);
    putBack = [[null, amount]];
  } else {
    const held = new Map<string, number>();
    for (const [key, value] of netLotQuantities(state, order.id)) {
      const [partId, lotId] = key.split("|") as [string, string];
      if (partId === part.id && value > 0) held.set(lotId, value);
    }
    let withoutLot = qty(Math.max(0, onOrder - [...held.values()].reduce((sum, value) => sum + value, 0)));
    if (!lines) {
      const only = [...held][0];
      if (held.size === 1 && !withoutLot && only && amount <= only[1]) {
        putBack = [[state.lots.find((lot) => lot.id === only[0]) as Lot, amount]];
      } else {
        throw unprocessable("Give the batches or serial numbers returned: the work order holds the part from more than one");
      }
    } else {
      putBack = [];
      const seen = new Set<string>();
      for (const line of lines) {
        if (part.tracking === "serial" && line.quantity !== 1) throw unprocessable(SERIAL_IS_ONE_UNIT);
        checkQuantity(part, line.quantity);
        let lot = findLot(state, part.id, line.number);
        const fromLot = lot ? held.get(lot.id) ?? 0 : 0;
        const beyond = qty(Math.max(0, line.quantity - fromLot));
        if (beyond > withoutLot) throw conflict(`Only ${quantityText(fromLot)} of ${lot ? lot.number : line.number} is on the work order`);
        withoutLot = qty(withoutLot - beyond);
        lot ??= getOrCreateLot(state, part, line.number, line.best_before, userId, false);
        if (seen.has(lot.id)) throw unprocessable(`${lot.number} is listed twice`);
        seen.add(lot.id);
        putBack.push([lot, line.quantity]);
      }
    }
  }
  const returned = {
    id: newId(), part_id: part.id, work_order_id: order.id, user_id: userId, quantity: amount, location_id: location.id, created_at: nowIso(),
  };
  state.returns.push(returned);
  for (const [lot, amountIn] of putBack) {
    post(state, { part_id: part.id, location_id: location.id, kind: "return", quantity: amountIn, user_id: userId, return_id: returned.id, lot_id: lot?.id });
  }
  return returnResponse(state, returned);
}

export function transferResponse(state: State, transfer: State["transfers"][number]) {
  const { idempotency_key: _key, ...rest } = transfer;
  return { ...rest, lots: documentLots(state, "transfer_id", transfer.id, 1) };
}

export function createTransfer(state: State, userId: string, key: string, body: Body) {
  const part = getPart(state, requiredText(body, "part_id"));
  const amount = quantity(body, "quantity");
  const lines = lotLines(body, "lots", amount);
  const fromId = requiredText(body, "from_location_id");
  const toId = requiredText(body, "to_location_id");
  if (fromId === toId) throw new Fail(422, [{ loc: ["body"], msg: "Value error, Choose two different locations", type: "value_error" }]);
  const existing = state.transfers.find((item) => item.idempotency_key === key);
  if (existing) {
    if (existing.part_id === part.id && existing.from_location_id === fromId && existing.to_location_id === toId && existing.quantity === amount && existing.user_id === userId) {
      return { status: 200, body: transferResponse(state, existing) };
    }
    throw conflict("Idempotency-Key has already been used for a different transfer");
  }
  checkQuantity(part, amount);
  const source = activeLocation(state, fromId);
  const target = activeLocation(state, toId);
  checkRoom(balanceOf(state, part.id, target.id), amount);
  const moved = lotsForTaking(state, part, source.id, amount, lines, userId);
  const transfer = {
    id: newId(), part_id: part.id, from_location_id: source.id, to_location_id: target.id, quantity: amount,
    user_id: userId, idempotency_key: key, created_at: nowIso(),
  };
  state.transfers.push(transfer);
  for (const [lot, amountMoved] of moved) {
    post(state, { part_id: part.id, location_id: source.id, kind: "transfer_out", quantity: -amountMoved, user_id: userId, transfer_id: transfer.id, lot_id: lot?.id });
    post(state, { part_id: part.id, location_id: target.id, kind: "transfer_in", quantity: amountMoved, user_id: userId, transfer_id: transfer.id, lot_id: lot?.id });
  }
  return { status: 201, body: transferResponse(state, transfer) };
}

export function newestFirst<T extends { created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function listMovements(state: State, query: URLSearchParams) {
  const partId = query.get("part_id");
  const locationId = query.get("location_id");
  const lotId = query.get("lot_id");
  const before = query.get("before_sequence");
  const limit = Math.min(500, Number(query.get("limit") ?? 100));
  if (partId) getPart(state, partId);
  if (locationId) getLocation(state, locationId);
  if (lotId && !state.lots.some((lot) => lot.id === lotId)) throw notFound("Lot");
  const lots = new Map(state.lots.map((lot) => [lot.id, lot.number]));
  const orders = new Map<string, string>();
  for (const item of state.withdrawals) orders.set(item.id, item.work_order_id);
  for (const item of state.returns) orders.set(item.id, item.work_order_id);
  return state.movements
    .filter((movement) => !partId || movement.part_id === partId)
    .filter((movement) => !locationId || movement.location_id === locationId)
    .filter((movement) => !lotId || movement.lot_id === lotId)
    .filter((movement) => !before || movement.sequence < Number(before))
    .sort((a, b) => b.sequence - a.sequence)
    .slice(0, limit)
    .map((movement) => ({
      ...movement,
      lot_number: movement.lot_id ? lots.get(movement.lot_id) ?? null : null,
      work_order_id: (movement.withdrawal_id && orders.get(movement.withdrawal_id)) || (movement.return_id && orders.get(movement.return_id)) || null,
    }));
}

