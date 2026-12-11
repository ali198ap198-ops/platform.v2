// Parts: numbers (primary, aliases, history), barcodes, prices, tracking and
// the image: a copy of backend/app/workshop/parts_service.py.

import {
  invalidBody,
  forbiddenCharacter,
  type Barcode,
  type Body,
  type Part,
  type PartNumber,
  type State,
  type Tracking,
  Fail,
  bool,
  clean,
  conflict,
  has,
  invalid,
  isWhole,
  newId,
  normalized,
  notFound,
  nowIso,
  number,
  oneOf,
  price,
  qty,
  quantity,
  quantityText,
  record,
  requiredText,
  text,
  unprocessable,
} from "./core.ts";
import {
  activeLocation,
  checkQuantity,
  defaultLocation,
  getPart,
  lotLines,
  post,
  resolveLines,
} from "./stock.ts";

const ARTICLE_NUMBER_EXISTS = "Article number already exists";
const CODE_IS_BARCODE = "The number is already a barcode of a part";
const CODE_IS_NUMBER = "The code is already an article number or alias of a part";
const BARCODE_EXISTS = "The barcode already exists";
const HAS_DECIMALS =
  "The part has a quantity with decimals (stock at a location, minimum level or a barcode factor). Change it first.";
const BEST_BEFORE_NEEDS_TRACKING = "Best-before dates need batch or serial numbers";
const SERIAL_NEEDS_WHOLE_UNITS = "A part with serial numbers is counted in whole units";
export const PART_BEING_COUNTED =
  "The part is being counted in an open stock count. Approve or cancel the count first.";

const TRACKINGS: Tracking[] = ["none", "batch", "serial"];
const SYMBOLOGIES = ["ean13", "ean8", "upca", "code128", "code39", "qr", "datamatrix", "other"] as const;

function activeNumber(state: State, value: string): PartNumber | undefined {
  const key = normalized(value);
  return state.partNumbers.find((item) => !item.retired_at && normalized(item.number) === key);
}

function barcodeWith(state: State, value: string): Barcode | undefined {
  const key = normalized(value);
  return state.barcodes.find((item) => normalized(item.code) === key);
}

function claimNumber(state: State, value: string) {
  if (barcodeWith(state, value)) throw conflict(CODE_IS_BARCODE);
}

function addNumber(state: State, values: Omit<PartNumber, "id" | "sequence" | "retired_at" | "retired_by">): PartNumber {
  // Its own order (part_numbers.sequence), apart from the stock ledger's.
  const sequence = state.partNumbers.reduce((highest, item) => Math.max(highest, item.sequence), 0) + 1;
  const row: PartNumber = { id: newId(), sequence, retired_at: null, retired_by: null, ...values };
  state.partNumbers.push(row);
  return row;
}

function earliestBestBefore(state: State, part: Part): string | null {
  const totals = new Map<string, number>();
  for (const balance of state.lotBalances) {
    if (balance.part_id === part.id) totals.set(balance.lot_id, (totals.get(balance.lot_id) ?? 0) + balance.quantity);
  }
  const dates = [...totals]
    .filter(([, total]) => total > 0)
    .map(([lotId]) => state.lots.find((lot) => lot.id === lotId)?.best_before ?? null)
    .filter((day): day is string => day !== null)
    .sort();
  return dates[0] ?? null;
}

function checkPurchasing(part: Part) {
  if (part.max_level !== null && part.min_level !== null && part.max_level < part.min_level) {
    throw unprocessable("The maximum level cannot be below the minimum level");
  }
  if (part.whole_units && !isWhole(part.max_level)) throw unprocessable("The part is counted in whole units");
}

function supplierField(state: State, body: Body): string | null {
  const id = text(body, "supplier_id");
  if (id && !state.suppliers.some((item) => item.id === id)) throw notFound("Supplier");
  return id;
}

export function partResponse(state: State, part: Part) {
  const codes = new Map(state.locations.map((location) => [location.id, location.code]));
  const balances = state.balances.filter((balance) => balance.part_id === part.id);
  const stock = qty(balances.reduce((sum, balance) => sum + balance.quantity, 0));
  const numbers = state.partNumbers.filter((item) => item.part_id === part.id).sort((a, b) => a.sequence - b.sequence);
  const active = new Set(numbers.filter((item) => !item.retired_at).map((item) => normalized(item.number)));
  const retired = new Map<string, PartNumber>();
  for (const item of numbers) {
    if (item.retired_at && !active.has(normalized(item.number))) retired.set(normalized(item.number), item);
  }
  return {
    id: part.id,
    article_number: part.article_number,
    name: part.name,
    description: part.description,
    stock_quantity: stock,
    created_at: part.created_at,
    unit: part.unit,
    whole_units: part.whole_units,
    unit_price: part.unit_price.toFixed(2),
    purchase_price: part.purchase_price === null ? null : part.purchase_price.toFixed(2),
    min_level: part.min_level,
    max_level: part.max_level,
    supplier_id: part.supplier_id,
    supplier_article_number: part.supplier_article_number,
    lead_time_days: part.lead_time_days,
    below_minimum: part.min_level !== null && stock < part.min_level,
    default_location_id: part.default_location_id,
    location: part.default_location_id ? codes.get(part.default_location_id) ?? null : null,
    needs_count: balances.some((balance) => balance.needs_count),
    stock_balances: balances
      .filter((balance) => balance.quantity !== 0 || balance.needs_count)
      .map((balance) => ({
        location_id: balance.location_id,
        location_code: codes.get(balance.location_id) ?? "",
        quantity: balance.quantity,
        needs_count: balance.needs_count,
      })),
    has_image: part.image_file !== null,
    image_file: part.image_file,
    barcodes: state.barcodes.filter((item) => item.part_id === part.id).map((item) => ({ ...item })),
    aliases: numbers.filter((item) => item.kind === "alias" && !item.retired_at).map((item) => item.number),
    retired_numbers: [...retired.values()].map((item) => ({ number: item.number, retired_at: item.retired_at as string })),
    tracking: part.tracking,
    tracks_best_before: part.tracks_best_before,
    earliest_best_before: earliestBestBefore(state, part),
  };
}

export function listParts(state: State) {
  return [...state.parts]
    .sort((a, b) => a.article_number.localeCompare(b.article_number))
    .map((part) => partResponse(state, part));
}

function articleNumber(body: Body, field: string): string {
  const value = requiredText(body, field, 100).trim();
  if (!value) throw invalid(field, "String should have at least 1 character");
  const found = forbiddenCharacter(value);
  if (found) {
    throw invalid(field, `Value error, Article number must not contain tabs, line breaks, invisible characters or special spaces (found ${found}); only ordinary spaces are allowed`);
  }

  return value;
}

export function createPart(state: State, userId: string | null, body: Body) {
  const value = articleNumber(body, "article_number");
  const name = requiredText(body, "name", 255).trim();
  const tracking = oneOf(body, "tracking", TRACKINGS, "none");
  const tracksBestBefore = bool(body, "tracks_best_before", false);
  const wholeUnits = bool(body, "whole_units", true);
  const initial = number(body, "initial_stock", { min: 0, max: 999_999_999.999, places: 3 }) ?? 0;
  const minLevel = number(body, "min_level", { min: 0, max: 999_999_999.999, places: 3 });
  if (tracksBestBefore && tracking === "none") throw invalid("tracks_best_before", `Value error, ${BEST_BEFORE_NEEDS_TRACKING}`);
  if (tracking === "serial" && !wholeUnits) throw invalid("tracking", `Value error, ${SERIAL_NEEDS_WHOLE_UNITS}`);
  if (tracking !== "none" && initial) {
    throw invalid("initial_stock", "Value error, The stock of a part with batch or serial numbers is entered with a receipt that names them");
  }
  const defaultId = text(body, "default_location_id");
  const location = defaultId ? activeLocation(state, defaultId) : defaultLocation(state);
  claimNumber(state, value);
  if (activeNumber(state, value)) throw conflict(ARTICLE_NUMBER_EXISTS);
  if (wholeUnits && !(isWhole(initial) && isWhole(minLevel))) throw unprocessable("The part is counted in whole units");
  const part: Part = {
    id: newId(),
    article_number: value,
    name,
    description: text(body, "description"),
    unit: (text(body, "unit", { max: 10 }) ?? "st").trim() || "st",
    whole_units: wholeUnits,
    unit_price: price(body, "unit_price") ?? 0,
    purchase_price: price(body, "purchase_price"),
    min_level: minLevel,
    max_level: number(body, "max_level", { min: 0, max: 999_999_999.999, places: 3 }),
    supplier_id: supplierField(state, body),
    supplier_article_number: clean(text(body, "supplier_article_number", { max: 100 })),
    lead_time_days: number(body, "lead_time_days", { min: 0, max: 365, places: 0 }),
    default_location_id: defaultId,
    tracking,
    tracks_best_before: tracksBestBefore,
    image: null,
    image_file: null,
    created_at: nowIso(),
  };
  checkPurchasing(part);
  state.parts.push(part);
  addNumber(state, { part_id: part.id, number: value, kind: "primary", note: null, created_by: userId, created_at: part.created_at });
  if (initial) post(state, { part_id: part.id, location_id: location.id, kind: "opening_balance", quantity: initial, user_id: userId });
  return partResponse(state, part);
}

function recordPrice(state: State, part: Part, userId: string, kind: string, from: number | null, to: number | null) {
  record(state, "part.price_changed", userId, "part", part.id, {
    article_number: part.article_number, price: kind,
    from: from === null ? null : from.toFixed(2), to: to === null ? null : to.toFixed(2),
  });
}

export function updatePart(state: State, userId: string, partId: string, body: Body) {
  const part = getPart(state, partId);
  const next = { ...part };
  const name = text(body, "name", { max: 255 });
  if (name) next.name = name;
  if (has(body, "description")) next.description = text(body, "description");
  const unit = text(body, "unit", { max: 10 });
  if (unit) next.unit = unit.trim();
  if (has(body, "min_level")) next.min_level = number(body, "min_level", { min: 0, max: 999_999_999.999, places: 3 });
  if (has(body, "max_level")) next.max_level = number(body, "max_level", { min: 0, max: 999_999_999.999, places: 3 });
  if (has(body, "supplier_id")) next.supplier_id = supplierField(state, body);
  if (has(body, "supplier_article_number")) next.supplier_article_number = clean(text(body, "supplier_article_number", { max: 100 }));
  if (has(body, "lead_time_days")) next.lead_time_days = number(body, "lead_time_days", { min: 0, max: 365, places: 0 });
  if (has(body, "whole_units") && body.whole_units !== null) {
    const whole = bool(body, "whole_units", part.whole_units);
    if (part.tracking === "serial" && !whole) throw unprocessable(SERIAL_NEEDS_WHOLE_UNITS);
    next.whole_units = whole;
  }
  if (has(body, "tracks_best_before") && body.tracks_best_before !== null) {
    const tracks = bool(body, "tracks_best_before", part.tracks_best_before);
    if (part.tracking === "none" && tracks) throw unprocessable(BEST_BEFORE_NEEDS_TRACKING);
    next.tracks_best_before = tracks;
  }
  if (next.whole_units && (
    state.balances.some((balance) => balance.part_id === part.id && !isWhole(balance.quantity)) ||
    !isWhole(next.min_level) ||
    state.barcodes.some((code) => code.part_id === part.id && !isWhole(code.factor))
  )) {
    throw new Fail(409, HAS_DECIMALS);
  }
  const salesPrice = price(body, "unit_price");
  if (has(body, "unit_price") && salesPrice !== null && salesPrice !== part.unit_price) {
    recordPrice(state, part, userId, "sales", part.unit_price, salesPrice);
    next.unit_price = salesPrice;
  }
  if (has(body, "purchase_price")) {
    const purchase = price(body, "purchase_price");
    if (purchase !== part.purchase_price) {
      recordPrice(state, part, userId, "purchase", part.purchase_price, purchase);
      next.purchase_price = purchase;
    }
  }
  if (has(body, "default_location_id")) {
    const locationId = text(body, "default_location_id");
    if (locationId && locationId !== part.default_location_id) activeLocation(state, locationId);
    next.default_location_id = locationId;
  }
  checkPurchasing(next);
  Object.assign(part, next);
  return partResponse(state, part);
}

export function partInOpenCount(state: State, partId: string): boolean {
  const open = new Set(state.counts.filter((count) => count.status === "counting" || count.status === "review").map((count) => count.id));
  return state.countLines.some((line) => open.has(line.count_id) && line.part_id === partId);
}

export function changeTracking(state: State, userId: string, partId: string, body: Body) {
  const part = getPart(state, partId);
  const next = oneOf(body, "tracking", TRACKINGS);
  const tracksBestBefore = bool(body, "tracks_best_before", false);
  if (tracksBestBefore && next === "none") throw invalid("tracks_best_before", `Value error, ${BEST_BEFORE_NEEDS_TRACKING}`);
  const rawLots = Array.isArray(body.lots) ? (body.lots as Body[]) : [];
  if (next === "none" && rawLots.length) {
    throw invalid("lots", "Value error, Lots are only given when the part gets batch or serial numbers");
  }
  if (partInOpenCount(state, part.id)) throw conflict(PART_BEING_COUNTED);
  const old = part.tracking;
  if (next === old) throw conflict("The part already has this tracking");
  if (next === "serial" && !part.whole_units) throw unprocessable(SERIAL_NEEDS_WHOLE_UNITS);
  const codes = new Map(state.locations.map((location) => [location.id, location.code]));
  const changeId = newId();
  const moved: Record<string, string>[] = [];
  // Checked on a copy first: nothing changes unless all of it can.
  if (old === "none") {
    const balances = state.balances.filter((balance) => balance.part_id === part.id);
    if (balances.some((balance) => balance.quantity < 0 || balance.needs_count)) {
      throw conflict("Count the part first: its stock at a location is below zero or flagged for a count");
    }
    const stock = new Map(balances.filter((balance) => balance.quantity > 0).map((balance) => [balance.location_id, balance.quantity]));
    const byLocation = new Map<string, Body[]>();
    for (const line of rawLots) {
      const locationId = requiredText(line, "location_id");
      if (!stock.has(locationId)) throw unprocessable("The part has no stock at a location in the list");
      byLocation.set(locationId, [...(byLocation.get(locationId) ?? []), line]);
    }
    part.tracking = next;
    part.tracks_best_before = tracksBestBefore;
    try {
      for (const [locationId, amount] of stock) {
        const given = byLocation.get(locationId) ?? [];
        const lines = given.length ? (lotLines({ lots: given }, "lots") ?? []) : [];
        if (qty(lines.reduce((sum, line) => sum + line.quantity, 0)) !== amount) {
          throw unprocessable(`The lots at ${codes.get(locationId)} must add up to its stock of ${quantityText(amount)}`);
        }
        const resolved = resolveLines(state, part, lines, userId, true);
        post(state, { part_id: part.id, location_id: locationId, kind: "tracking_change", quantity: -amount, user_id: userId, tracking_change_id: changeId });
        for (const [lot, lotAmount] of resolved) {
          post(state, { part_id: part.id, location_id: locationId, kind: "tracking_change", quantity: lotAmount, user_id: userId, tracking_change_id: changeId, lot_id: lot.id });
          moved.push({ location: codes.get(locationId) ?? "", lot: lot.number, quantity: quantityText(lotAmount) });
        }
      }
    } catch (error) {
      part.tracking = old;
      throw error;
    }
  } else if (next === "none") {
    const lotRows = state.lotBalances.filter((balance) => balance.part_id === part.id && balance.quantity !== 0);
    part.tracking = next;
    part.tracks_best_before = false;
    const byLocation = new Map<string, typeof lotRows>();
    for (const row of lotRows) byLocation.set(row.location_id, [...(byLocation.get(row.location_id) ?? []), row]);
    // A row without a lot is refused for a tracked part, so the lots are
    // emptied with the tracking already changed, as the backend's
    // tracking_change rows are exempt from that rule.
    for (const [locationId, rows] of byLocation) {
      const total = qty(rows.reduce((sum, row) => sum + row.quantity, 0));
      if (total) post(state, { part_id: part.id, location_id: locationId, kind: "tracking_change", quantity: total, user_id: userId, tracking_change_id: changeId });
      for (const row of [...rows].sort((a, b) => a.quantity - b.quantity)) {
        const lotAmount = row.quantity;
        post(state, { part_id: part.id, location_id: locationId, kind: "tracking_change", quantity: -lotAmount, user_id: userId, tracking_change_id: changeId, lot_id: row.lot_id });
        moved.push({ location: codes.get(locationId) ?? "", lot: state.lots.find((lot) => lot.id === row.lot_id)?.number ?? "", quantity: quantityText(lotAmount) });
      }
    }
  } else {
    if (state.lotBalances.some((balance) => balance.part_id === part.id && balance.quantity !== 0)) {
      throw conflict("Batch and serial numbers can only be swapped while the part has no stock in lots");
    }
    part.tracking = next;
  }
  part.tracks_best_before = tracksBestBefore;
  record(state, "part.tracking_changed", userId, "part", part.id, {
    article_number: part.article_number, from: old, to: next, tracks_best_before: part.tracks_best_before, lots: moved,
  });
  return partResponse(state, part);
}

// GS1 check digit of the digits before it.
function checkDigit(digits: string): number {
  let sum = 0;
  [...digits].reverse().forEach((char, index) => {
    sum += Number(char) * (index % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10;
}

const LENGTHS: Record<string, [number, string]> = { ean13: [13, "EAN-13"], ean8: [8, "EAN-8"], upca: [12, "UPC-A"] };

export function addBarcode(state: State, userId: string, partId: string, body: Body) {
  const code = articleNumber(body, "code");
  const symbology = oneOf(body, "symbology", SYMBOLOGIES);
  const factor = has(body, "factor") ? quantity(body, "factor") : 1;
  const packageName = text(body, "package", { max: 30 });
  // Checked after the fields, as the model validator is.
  const known = LENGTHS[symbology];
  if (known) {
    const [length, name] = known;
    if (!/^\d+$/.test(code) || code.length !== length) throw invalidBody(`${name} codes have exactly ${length} digits`);
    if (checkDigit(code.slice(0, -1)) !== Number(code.slice(-1))) throw invalidBody(`The check digit of the ${name} code is wrong`);
  } else if (symbology === "code39" && !/^[0-9A-Z \-.$/+%]+$/.test(code)) {
    throw invalidBody("Code 39 codes have only digits, capital letters, spaces and - . $ / + %");
  }
  const part = getPart(state, partId);
  checkQuantity(part, factor);
  if (activeNumber(state, code)) throw conflict(CODE_IS_NUMBER);
  if (barcodeWith(state, code)) throw conflict(BARCODE_EXISTS);
  const barcode: Barcode = {
    id: newId(), part_id: part.id, code, symbology, package: packageName?.trim() || null, factor,
    created_by: userId, created_at: nowIso(),
  };
  state.barcodes.push(barcode);
  return barcode;
}

export function removeBarcode(state: State, partId: string, barcodeId: string) {
  getPart(state, partId);
  const index = state.barcodes.findIndex((item) => item.id === barcodeId && item.part_id === partId);
  if (index < 0) throw notFound("Barcode");
  state.barcodes.splice(index, 1);
}

export function partNumbers(state: State, partId: string) {
  getPart(state, partId);
  return state.partNumbers
    .filter((item) => item.part_id === partId)
    .sort((a, b) => a.sequence - b.sequence)
    .map(({ sequence: _sequence, ...item }) => ({ ...item, normalized_number: normalized(item.number) }));
}

function numberResponse(item: PartNumber) {
  const { sequence: _sequence, ...rest } = item;
  return { ...rest, normalized_number: normalized(item.number) };
}

export function addAlias(state: State, userId: string, partId: string, body: Body) {
  const value = articleNumber(body, "number");
  claimNumber(state, value);
  const part = getPart(state, partId);
  if (activeNumber(state, value)) throw conflict(ARTICLE_NUMBER_EXISTS);
  return numberResponse(addNumber(state, {
    part_id: part.id, number: value, kind: "alias", note: text(body, "note", { max: 500 }), created_by: userId, created_at: nowIso(),
  }));
}

export function retireAlias(state: State, userId: string, partId: string, numberId: string) {
  getPart(state, partId);
  const item = state.partNumbers.find((row) => row.id === numberId && row.part_id === partId);
  if (!item) throw notFound("Part number");
  if (item.kind === "primary") throw conflict("The primary number cannot be retired. Change the primary number instead.");
  if (item.retired_at) throw conflict("Part number is already retired");
  item.retired_at = nowIso();
  item.retired_by = userId;
  return numberResponse(item);
}

export function changePrimaryNumber(state: State, userId: string, partId: string, body: Body) {
  const value = articleNumber(body, "number");
  const keepOld = bool(body, "keep_old_as_alias", false);
  const note = text(body, "note", { max: 500 });
  claimNumber(state, value);
  const part = getPart(state, partId);
  const current = state.partNumbers.find((item) => item.part_id === part.id && item.kind === "primary" && !item.retired_at);
  if (!current) throw conflict("Part has no active primary number");
  if (value === current.number) throw conflict("The new primary number is the same as the current one");
  const caseOnly = normalized(value) === normalized(current.number);
  const at = nowIso();
  if (!caseOnly) {
    const existing = activeNumber(state, value);
    if (existing && existing.part_id !== part.id) throw conflict(ARTICLE_NUMBER_EXISTS);
    if (existing) {
      existing.retired_at = at;
      existing.retired_by = userId;
    }
  }
  current.retired_at = at;
  current.retired_by = userId;
  part.article_number = value;
  if (keepOld && !caseOnly) {
    addNumber(state, { part_id: part.id, number: current.number, kind: "alias", note, created_by: userId, created_at: at });
  }
  addNumber(state, { part_id: part.id, number: value, kind: "primary", note, created_by: userId, created_at: at });
  return partResponse(state, part);
}

export function setImage(state: State, partId: string, dataUrl: string) {
  const part = getPart(state, partId);
  part.image = dataUrl;
  part.image_file = `${newId()}.webp`;
  return partResponse(state, part);
}

export function removeImage(state: State, partId: string) {
  const part = getPart(state, partId);
  part.image = null;
  part.image_file = null;
  return partResponse(state, part);
}

