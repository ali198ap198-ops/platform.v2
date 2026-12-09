// Single counts (reconciliations) and stock counts (inventeringar): a copy
// of backend/app/workshop/{reconciliation_service,stock_count_service}.py.

import {
  type Body,
  type CountLine,
  type Part,
  type State,
  type StockCount,
  bool,
  conflict,
  dateValue,
  forbidden,
  has,
  invalid,
  money,
  moneyText,
  newId,
  notFound,
  nowIso,
  number,
  oneOf,
  qty,
  quantity,
  quantityText,
  record,
  requiredText,
  text,
  unprocessable,
} from "./core.ts";
import {
  LOT_REQUIRED_FOR_COUNT,
  NOT_TRACKED,
  SERIAL_IS_ONE_UNIT,
  activeLocation,
  balanceOf,
  checkQuantity,
  clearCountFlag,
  getOrCreateLot,
  getPart,
  isTracked,
  locationForPart,
  lotBalance,
  post,
} from "./stock.ts";

const OPEN = ["counting", "review"];

function openCountOf(state: State, partId: string, locationId: string): StockCount | undefined {
  const lines = state.countLines.filter((line) => line.part_id === partId && line.location_id === locationId);
  return state.counts.find((count) => OPEN.includes(count.status) && lines.some((line) => line.count_id === count.id));
}

// -------------------------
// Reconciliations
// -------------------------

function reconciliationResponse(state: State, item: State["reconciliations"][number]) {
  const lot = item.lot_id ? state.lots.find((row) => row.id === item.lot_id) : undefined;
  return { ...item, lot_number: lot?.number ?? null, lot_best_before: lot?.best_before ?? null };
}

export function listReconciliations(state: State) {
  return [...state.reconciliations].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((item) => reconciliationResponse(state, item));
}

export function createReconciliation(state: State, userId: string, body: Body) {
  const part = getPart(state, requiredText(body, "part_id"));
  const actual = number(body, "actual_quantity", { required: true, min: 0, max: 999_999_999.999, places: 3 }) as number;
  const lotNumber = text(body, "lot_number", { max: 100 });
  const bestBefore = dateValue(body, "best_before");
  checkQuantity(part, actual);
  const location = locationForPart(state, part, text(body, "location_id"));
  const inCount = openCountOf(state, part.id, location.id);
  if (inCount) throw conflict(`The stock is being counted in the stock count "${inCount.name}". Count it there.`);
  let lotId: string | null = null;
  let expected: number;
  if (isTracked(part)) {
    if (!lotNumber) throw unprocessable(LOT_REQUIRED_FOR_COUNT);
    if (part.tracking === "serial" && actual > 1) throw unprocessable(SERIAL_IS_ONE_UNIT);
    const lot = getOrCreateLot(state, part, lotNumber, bestBefore, userId, part.tracks_best_before);
    lotId = lot.id;
    expected = lotBalance(state, part.id, location.id, lot.id);
  } else if (lotNumber || bestBefore) {
    throw unprocessable(NOT_TRACKED);
  } else {
    expected = balanceOf(state, part.id, location.id);
  }
  const item = {
    id: newId(), part_id: part.id, location_id: location.id, lot_id: lotId, expected_quantity: expected, actual_quantity: actual,
    status: "pending" as const, notes: text(body, "notes", { max: 2000 }), created_by: userId, reviewed_by: null, reviewed_at: null, created_at: nowIso(),
  };
  state.reconciliations.push(item);
  return reconciliationResponse(state, item);
}

const STOCK_CHANGED = "Stock has changed since the count was recorded. Create a new reconciliation.";

export function reviewReconciliation(state: State, userId: string, id: string, body: Body) {
  const decision = oneOf(body, "decision", ["approved", "rejected"] as const);
  const item = state.reconciliations.find((row) => row.id === id);
  if (!item) throw notFound("Reconciliation");
  if (item.status !== "pending") throw conflict("Reconciliation has already been reviewed");
  if (decision === "approved" && item.created_by === userId) throw conflict("You registered this count. Someone else must approve it.");
  if (decision === "approved") {
    const part = getPart(state, item.part_id);
    if ((item.lot_id !== null) !== isTracked(part)) throw conflict(STOCK_CHANGED);
    const current = item.lot_id ? lotBalance(state, part.id, item.location_id, item.lot_id) : balanceOf(state, part.id, item.location_id);
    if (current !== item.expected_quantity) throw conflict(STOCK_CHANGED);
    const difference = qty(item.actual_quantity - item.expected_quantity);
    if (difference) {
      post(state, { part_id: part.id, location_id: item.location_id, kind: "count_adjustment", quantity: difference, user_id: userId, reconciliation_id: item.id, lot_id: item.lot_id });
    }
    clearCountFlag(state, part.id, item.location_id);
  }
  item.status = decision;
  item.reviewed_by = userId;
  item.reviewed_at = nowIso();
  const lot = item.lot_id ? state.lots.find((row) => row.id === item.lot_id) : undefined;
  record(state, decision === "approved" ? "reconciliation.approved" : "reconciliation.rejected", userId, "reconciliation", item.id, {
    part_id: item.part_id, location_id: item.location_id, lot: lot?.number ?? null, expected: quantityText(item.expected_quantity),
    counted: quantityText(item.actual_quantity), difference: quantityText(item.actual_quantity - item.expected_quantity), counted_by: item.created_by,
  });
  return reconciliationResponse(state, item);
}

// -------------------------
// Stock counts
// -------------------------

const NOT_COUNTING = "The count is not open for counting";
const NOT_IN_REVIEW = "The count is not in review";
const COUNT_CLOSED = "The count is approved or cancelled";
const TRACKING_CHANGED = "The part's batch or serial tracking changed after the count was created";
const COUNTING_KINDS = ["count_adjustment", "stock_count", "tracking_change"];
const REASONS = ["damaged", "expired", "shrinkage", "misplaced", "registration_error", "found", "other"] as const;

function getCount(state: State, id: string): StockCount {
  const count = state.counts.find((item) => item.id === id);
  if (!count) throw notFound("Stock count");
  return count;
}

function scope(state: State, rootId: string | null): Set<string> | null {
  if (!rootId) return null;
  const found = new Set([rootId]);
  const stack = [rootId];
  while (stack.length) {
    const current = stack.pop();
    for (const location of state.locations) {
      if (location.parent_id === current && !found.has(location.id)) {
        found.add(location.id);
        stack.push(location.id);
      }
    }
  }
  return found;
}

function countedLocation(state: State, count: StockCount, locationId: string) {
  const location = activeLocation(state, locationId);
  const within = scope(state, count.location_id);
  if (within && !within.has(location.id)) throw unprocessable("The location is not part of the count");
  return location;
}

function longestUncounted(state: State, partIds: Set<string>, limit: number): Set<string> {
  const last = new Map<string, string>();
  const seen = (partId: string, at: string | null) => {
    if (at && (!last.has(partId) || (last.get(partId) as string) < at)) last.set(partId, at);
  };
  for (const item of state.reconciliations) if (item.status === "approved") seen(item.part_id, item.reviewed_at);
  for (const line of state.countLines) {
    const count = state.counts.find((row) => row.id === line.count_id);
    if (count?.status === "approved") seen(line.part_id, count.approved_at);
  }
  const parts = state.parts.filter((part) => partIds.has(part.id));
  parts.sort((a, b) => {
    const at = last.get(a.id) ?? "";
    const bt = last.get(b.id) ?? "";
    return at.localeCompare(bt) || a.article_number.localeCompare(b.article_number);
  });
  return new Set(parts.slice(0, limit).map((part) => part.id));
}

function linesFor(state: State, balances: [string, string][]): [string, string, string | null][] {
  const lines: [string, string, string | null][] = [];
  for (const [partId, locationId] of balances) {
    if (!isTracked(getPart(state, partId))) {
      lines.push([partId, locationId, null]);
      continue;
    }
    const rows = state.lotBalances.filter((row) => row.part_id === partId && row.location_id === locationId);
    const inStock = rows.filter((row) => row.quantity !== 0);
    for (const row of inStock.length ? inStock : rows) lines.push([partId, locationId, row.lot_id]);
  }
  return lines;
}

function lotFor(state: State, userId: string, part: Part, lotNumber: string | null, bestBefore: string | null): string | null {
  if (isTracked(part)) {
    if (!lotNumber) throw unprocessable(LOT_REQUIRED_FOR_COUNT);
    return getOrCreateLot(state, part, lotNumber, bestBefore, userId, part.tracks_best_before).id;
  }
  if (lotNumber || bestBefore) throw unprocessable(NOT_TRACKED);
  return null;
}

function lineOf(state: State, count: StockCount, partId: string, locationId: string, lotId: string | null): CountLine {
  let line = state.countLines.find((row) => row.count_id === count.id && row.part_id === partId && row.location_id === locationId && row.lot_id === lotId);
  if (!line) {
    line = {
      id: newId(), count_id: count.id, part_id: partId, location_id: locationId, lot_id: lotId, round: 1, found: true, recount: false,
      reason: null, note: null, expected_quantity: null, expected_sequence: null,
    };
    state.countLines.push(line);
  }
  return line;
}

function checkTracking(line: CountLine, part: Part) {
  if ((line.lot_id !== null) !== isTracked(part)) throw conflict(TRACKING_CHANGED);
}

function balanceMovements(state: State, line: CountLine) {
  return state.movements.filter(
    (movement) => movement.part_id === line.part_id && movement.location_id === line.location_id && (line.lot_id === null || movement.lot_id === line.lot_id),
  );
}

function snapshot(state: State, line: CountLine) {
  if (line.expected_quantity !== null) return;
  line.expected_quantity = line.lot_id ? lotBalance(state, line.part_id, line.location_id, line.lot_id) : balanceOf(state, line.part_id, line.location_id);
  line.expected_sequence = Math.max(0, ...balanceMovements(state, line).map((movement) => movement.sequence));
}

function counted(state: State, line: CountLine): number | null {
  const entries = state.countEntries.filter((entry) => entry.line_id === line.id && entry.round === line.round);
  return entries.length ? qty(entries.reduce((sum, entry) => sum + entry.quantity, 0)) : null;
}

function movedSince(state: State, line: CountLine): number {
  return qty(balanceMovements(state, line).filter((movement) => movement.sequence > (line.expected_sequence ?? 0)).reduce((sum, movement) => sum + movement.quantity, 0));
}

function staleLines(state: State, lines: CountLine[]): number {
  return lines.filter((line) => line.expected_sequence !== null && balanceMovements(state, line).some(
    (movement) => movement.sequence > (line.expected_sequence as number) && COUNTING_KINDS.includes(movement.kind),
  )).length;
}

function linesOf(state: State, countId: string) {
  return state.countLines.filter((line) => line.count_id === countId);
}

function uncounted(state: State, countId: string): number {
  return linesOf(state, countId).filter((line) => counted(state, line) === null).length;
}

function openUnknowns(state: State, countId: string): number {
  return state.countUnknowns.filter((unknown) => unknown.count_id === countId && !unknown.resolution).length;
}

function countedBy(state: State, countId: string, userId: string): boolean {
  return state.countEntries.some((entry) => entry.count_id === countId && entry.user_id === userId) ||
    state.countUnknowns.some((unknown) => unknown.count_id === countId && unknown.user_id === userId);
}

function checkLineTotals(state: State, lines: CountLine[]) {
  for (const line of lines) {
    const total = counted(state, line) ?? 0;
    if (total < 0) throw unprocessable("The counted quantity cannot be below zero");
    if (getPart(state, line.part_id).tracking === "serial" && total > 1) throw unprocessable(SERIAL_IS_ONE_UNIT);
  }
}

function showsExpected(count: StockCount, canApprove: boolean): boolean {
  if (!count.blind || count.status === "approved" || count.status === "cancelled") return true;
  return canApprove && count.status === "review";
}

function emailOf(state: State, userId: string): string {
  return state.users.find((user) => user.id === userId)?.email ?? "";
}

function codeOf(state: State, locationId: string): string {
  return state.locations.find((location) => location.id === locationId)?.code ?? "";
}

function lineOrder(state: State) {
  return (a: CountLine, b: CountLine) => {
    const key = (line: CountLine) => [codeOf(state, line.location_id), getPart(state, line.part_id).article_number, line.lot_id ? state.lots.find((lot) => lot.id === line.lot_id)?.number ?? "" : ""];
    const [x, y] = [key(a), key(b)];
    for (let index = 0; index < 3; index += 1) {
      const order = (x[index] as string).localeCompare(y[index] as string);
      if (order) return order;
    }
    return 0;
  };
}

function lineRows(state: State, count: StockCount, lines: CountLine[], visible: boolean) {
  const live = visible && OPEN.includes(count.status);
  return lines.map((line) => {
    const part = getPart(state, line.part_id);
    const lot = line.lot_id ? state.lots.find((row) => row.id === line.lot_id) : undefined;
    const total = counted(state, line);
    const expected = visible ? line.expected_quantity : null;
    const difference = total !== null && expected !== null ? qty(total - expected) : null;
    const value = difference !== null && part.purchase_price !== null ? money(difference * part.purchase_price) : null;
    return {
      id: line.id, part_id: part.id, article_number: part.article_number, part_name: part.name, unit: part.unit,
      whole_units: part.whole_units, tracking: part.tracking, location_id: line.location_id, location_code: codeOf(state, line.location_id),
      lot_id: line.lot_id, lot_number: lot?.number ?? null, lot_best_before: lot?.best_before ?? null, round: line.round,
      found: line.found, recount: line.recount, reason: line.reason, note: line.note, counted: total, expected, difference,
      purchase_price: moneyText(part.purchase_price), difference_value: visible ? moneyText(value) : null,
      moved_since: live && line.expected_sequence !== null ? movedSince(state, line) : null,
      entries: state.countEntries
        .filter((entry) => entry.line_id === line.id)
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((entry) => ({
          id: entry.id, round: entry.round, quantity: entry.quantity, comment: entry.comment, user_id: entry.user_id,
          user_email: emailOf(state, entry.user_id), created_at: entry.created_at,
        })),
    };
  });
}

function unknownRow(state: State, unknown: State["countUnknowns"][number]) {
  const { count_id: _count, ...rest } = unknown;
  return { ...rest, location_code: codeOf(state, unknown.location_id), user_email: emailOf(state, unknown.user_id) };
}

function summary(state: State, count: StockCount) {
  const lines = linesOf(state, count.id);
  return {
    ...count,
    line_count: lines.length,
    counted_count: lines.filter((line) => counted(state, line) !== null).length,
    open_unknown_count: openUnknowns(state, count.id),
  };
}

export function listCounts(state: State, query: URLSearchParams) {
  const status = query.get("status");
  const limit = Number(query.get("limit") ?? 100);
  return state.counts
    .filter((count) => !status || count.status === status)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
    .map((count) => summary(state, count));
}

export function countDetail(state: State, id: string, userId: string, canApprove: boolean) {
  const count = getCount(state, id);
  const visible = showsExpected(count, canApprove);
  const rows = lineRows(state, count, [...linesOf(state, count.id)].sort(lineOrder(state)), visible);
  const values = rows.map((row) => row.difference_value).filter((value): value is string => value !== null);
  return {
    ...summary(state, count),
    shows_expected: visible,
    counted_by_you: countedBy(state, count.id, userId),
    difference_value: visible ? moneyText(values.reduce((sum, value) => sum + Number(value), 0)) : null,
    lines: rows,
    unknowns: state.countUnknowns
      .filter((unknown) => unknown.count_id === count.id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((unknown) => unknownRow(state, unknown)),
  };
}

export function createCount(state: State, userId: string, body: Body): StockCount {
  const name = requiredText(body, "name", 100).trim();
  const kind = oneOf(body, "kind", ["full", "rolling", "flagged"] as const);
  const blind = bool(body, "blind", false);
  const locationId = text(body, "location_id");
  const parts = number(body, "parts", { min: 1, max: 500 });
  if (parts !== null && kind !== "rolling") throw invalid("parts", "Value error, Only a rolling count takes a number of parts");
  // StockCountCreate.part_ids: only these parts (the assistant's targeted count).
  const partIds = Array.isArray(body.part_ids) ? new Set(body.part_ids.map(String)) : null;
  if (partIds && (partIds.size < 1 || partIds.size > 500)) throw invalid("part_ids", "List should have between 1 and 500 items");
  if (locationId) activeLocation(state, locationId);
  const within = scope(state, locationId);
  const busy = new Set(
    state.countLines
      .filter((line) => OPEN.includes(getCount(state, line.count_id).status))
      .map((line) => `${line.part_id}|${line.location_id}`),
  );
  let balances: [string, string][] = state.balances
    .filter((balance) => (kind === "flagged" ? balance.needs_count : balance.quantity !== 0 || balance.needs_count))
    .filter((balance) => !within || within.has(balance.location_id))
    .filter((balance) => !partIds || partIds.has(balance.part_id))
    .filter((balance) => !busy.has(`${balance.part_id}|${balance.location_id}`))
    .map((balance) => [balance.part_id, balance.location_id]);
  if (kind === "rolling") {
    const chosen = longestUncounted(state, new Set(balances.map(([partId]) => partId)), parts ?? 20);
    balances = balances.filter(([partId]) => chosen.has(partId));
  }
  const lines = linesFor(state, balances);
  if (!lines.length) throw conflict("There is nothing to count here that is not already being counted in another count");
  const count: StockCount = {
    id: newId(), name, kind, blind, location_id: locationId, status: "counting", notes: text(body, "notes", { max: 2000 }),
    created_by: userId, created_at: nowIso(), submitted_by: null, submitted_at: null, approved_by: null, approved_at: null,
    cancelled_by: null, cancelled_at: null,
  };
  state.counts.push(count);
  for (const [partId, lineLocation, lotId] of lines) {
    state.countLines.push({
      id: newId(), count_id: count.id, part_id: partId, location_id: lineLocation, lot_id: lotId, round: 1, found: false,
      recount: false, reason: null, note: null, expected_quantity: null, expected_sequence: null,
    });
  }
  return count;
}

export function addEntries(state: State, userId: string, countId: string, body: Body, canApprove: boolean) {
  const count = getCount(state, countId);
  if (count.status !== "counting") throw conflict(NOT_COUNTING);
  const raw = body.entries;
  if (!Array.isArray(raw) || !raw.length) throw invalid("entries", "List should have at least 1 item after validation");
  const touched = new Map<string, CountLine>();
  for (const [index, item] of raw.entries()) {
    const entry = (item ?? {}) as Body;
    const amount = number(entry, "quantity", { required: true, min: -999_999_999.999, max: 999_999_999.999, places: 3 }) as number;
    const lineId = text(entry, "line_id");
    let line: CountLine;
    if (lineId) {
      const found = state.countLines.find((row) => row.id === lineId && row.count_id === count.id);
      if (!found) throw notFound("Count line");
      line = found;
    } else {
      const partId = text(entry, "part_id");
      const locationId = text(entry, "location_id");
      if (!partId || !locationId) throw invalid(`entries.${index}`, "Value error, Give either a line of the count or a part and a location");
      const part = getPart(state, partId);
      const location = countedLocation(state, count, locationId);
      const lotId = lotFor(state, userId, part, text(entry, "lot_number", { max: 100 }), dateValue(entry, "best_before"));
      line = lineOf(state, count, part.id, location.id, lotId);
    }
    const part = getPart(state, line.part_id);
    checkTracking(line, part);
    checkQuantity(part, Math.abs(amount));
    snapshot(state, line);
    state.countEntries.push({
      id: newId(), count_id: count.id, line_id: line.id, round: line.round, quantity: amount,
      comment: text(entry, "comment", { max: 500 }), user_id: userId, created_at: nowIso(),
    });
    line.recount = false;
    touched.set(line.id, line);
  }
  checkLineTotals(state, [...touched.values()]);
  return lineRows(state, count, [...touched.values()].sort(lineOrder(state)), showsExpected(count, canApprove));
}

export function addUnknown(state: State, userId: string, countId: string, body: Body) {
  const count = getCount(state, countId);
  if (count.status !== "counting") throw conflict(NOT_COUNTING);
  const location = countedLocation(state, count, requiredText(body, "location_id"));
  const unknown = {
    id: newId(), count_id: count.id, location_id: location.id, description: requiredText(body, "description", 500).trim(),
    code: text(body, "code", { max: 100 }), quantity: quantity(body, "quantity"), user_id: userId, created_at: nowIso(),
    resolution: null, line_id: null, resolved_by: null, resolved_at: null, resolution_comment: null,
  };
  state.countUnknowns.push(unknown);
  return unknownRow(state, unknown);
}

export function resolveUnknown(state: State, userId: string, countId: string, unknownId: string, body: Body) {
  const count = getCount(state, countId);
  if (!OPEN.includes(count.status)) throw conflict(COUNT_CLOSED);
  const resolution = oneOf(body, "resolution", ["linked", "dismissed"] as const);
  const unknown = state.countUnknowns.find((row) => row.id === unknownId && row.count_id === count.id);
  if (!unknown) throw notFound("Unknown item");
  if (unknown.resolution) throw conflict("The item is already linked to a part or dismissed");
  if (resolution === "linked") {
    const part = getPart(state, requiredText(body, "part_id"));
    const location = activeLocation(state, unknown.location_id);
    checkQuantity(part, unknown.quantity);
    const lotId = lotFor(state, userId, part, text(body, "lot_number", { max: 100 }), dateValue(body, "best_before"));
    const line = lineOf(state, count, part.id, location.id, lotId);
    checkTracking(line, part);
    snapshot(state, line);
    state.countEntries.push({
      id: newId(), count_id: count.id, line_id: line.id, round: line.round, quantity: unknown.quantity,
      comment: unknown.description, user_id: unknown.user_id, created_at: nowIso(),
    });
    line.recount = false;
    checkLineTotals(state, [line]);
    unknown.line_id = line.id;
  }
  unknown.resolution = resolution;
  unknown.resolved_by = userId;
  unknown.resolved_at = nowIso();
  unknown.resolution_comment = text(body, "comment", { max: 500 });
  return unknownRow(state, unknown);
}

export function updateLine(state: State, countId: string, lineId: string, body: Body, canApprove: boolean) {
  const count = getCount(state, countId);
  if (!OPEN.includes(count.status)) throw conflict(COUNT_CLOSED);
  const line = state.countLines.find((row) => row.id === lineId && row.count_id === count.id);
  if (!line) throw notFound("Count line");
  if (has(body, "reason")) line.reason = body.reason === null ? null : oneOf(body, "reason", REASONS);
  if (has(body, "note")) line.note = text(body, "note", { max: 500 });
  return lineRows(state, count, [line], showsExpected(count, canApprove))[0];
}

export function submitCount(state: State, userId: string, countId: string) {
  const count = getCount(state, countId);
  if (count.status !== "counting") throw conflict(NOT_COUNTING);
  const missing = uncounted(state, count.id);
  if (missing) throw conflict(`${missing} lines are not counted yet. Count them (0 if none are there).`);
  count.status = "review";
  count.submitted_by = userId;
  count.submitted_at = nowIso();
}

export function recount(state: State, userId: string, countId: string, body: Body) {
  const count = getCount(state, countId);
  if (count.status !== "review") throw conflict(NOT_IN_REVIEW);
  const ids = Array.isArray(body.line_ids) ? (body.line_ids as string[]) : [];
  if (!ids.length) throw invalid("line_ids", "List should have at least 1 item after validation");
  const wanted = new Set(ids);
  const lines = linesOf(state, count.id).filter((line) => wanted.has(line.id));
  if (lines.length !== wanted.size) throw notFound("Count line");
  for (const line of lines) {
    line.round += 1;
    line.expected_quantity = null;
    line.expected_sequence = null;
    line.recount = true;
  }
  count.status = "counting";
  record(state, "stock_count.recount_requested", userId, "stock_count", count.id, { name: count.name, lines: lines.length });
}

export function approveCount(state: State, userId: string, countId: string) {
  const count = getCount(state, countId);
  if (count.status !== "review") throw conflict(NOT_IN_REVIEW);
  if (countedBy(state, count.id, userId)) throw conflict("You counted in this count. Someone else must approve it.");
  const open = openUnknowns(state, count.id);
  if (open) throw conflict(`${open} unknown items are not linked to a part or dismissed yet`);
  const missing = uncounted(state, count.id);
  if (missing) throw conflict(`${missing} lines are not counted yet. Count them (0 if none are there).`);
  const lines = linesOf(state, count.id);
  const stale = staleLines(state, lines) + lines.filter((line) => (line.lot_id !== null) !== isTracked(getPart(state, line.part_id))).length;
  if (stale) {
    throw conflict(`The stock of ${stale} lines was counted again or got batch or serial numbers after it was counted here. Send them for a recount.`);
  }
  let adjusted = 0;
  let value = 0;
  const balances = new Set<string>();
  for (const line of lines) {
    const difference = qty((counted(state, line) as number) - (line.expected_quantity as number));
    balances.add(`${line.part_id}|${line.location_id}`);
    if (!difference) continue;
    post(state, { part_id: line.part_id, location_id: line.location_id, kind: "stock_count", quantity: difference, user_id: userId, stock_count_id: count.id, lot_id: line.lot_id });
    adjusted += 1;
    const purchase = getPart(state, line.part_id).purchase_price;
    if (purchase !== null) value += money(difference * purchase);
  }
  for (const key of balances) {
    const [partId, locationId] = key.split("|") as [string, string];
    clearCountFlag(state, partId, locationId);
  }
  count.status = "approved";
  count.approved_by = userId;
  count.approved_at = nowIso();
  record(state, "stock_count.approved", userId, "stock_count", count.id, {
    name: count.name, kind: count.kind, lines: lines.length, adjusted, value: money(value).toFixed(2),
  });
}

export function cancelCount(state: State, userId: string, countId: string, canApprove: boolean) {
  const count = getCount(state, countId);
  if (!OPEN.includes(count.status)) throw conflict(COUNT_CLOSED);
  if (count.created_by !== userId && !canApprove) {
    throw forbidden("Only the person who created the count, or someone who approves counts, can cancel it");
  }
  count.status = "cancelled";
  count.cancelled_by = userId;
  count.cancelled_at = nowIso();
  record(state, "stock_count.cancelled", userId, "stock_count", count.id, { name: count.name, kind: count.kind });
}

export const COUNT_TEXT = {
  kind: { full: "Hel inventering", rolling: "Rullande inventering", flagged: "Flaggade artiklar" } as Record<string, string>,
  status: { counting: "Räknas", review: "Granskas", approved: "Godkänd", cancelled: "Avbruten" } as Record<string, string>,
  reason: {
    damaged: "Skadad", expired: "Utgånget datum", shrinkage: "Svinn", misplaced: "Fel plats",
    registration_error: "Registreringsfel", found: "Hittad", other: "Annat",
  } as Record<string, string>,
};
