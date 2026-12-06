// Stock locations: labels, the tree order, and where a movement happens
// when the user does not choose. Mirrors backend/app/workshop/
// locations_service.py; the backend stays the authority. Pure functions,
// tested in tests/locations.test.ts.

import type { LocationKind, PartBalance, StockLocation, StockMovement } from "./types";

// What the functions need of a part; the job flow's StockPart has the same.
type HasBalances = { stock_balances?: PartBalance[] };
type HasHome = { default_location_id?: string | null };

export const KIND_LABELS: Record<LocationKind, string> = {
  warehouse: "Lager",
  zone: "Zon",
  shelf: "Hylla",
  bin: "Fack",
  vehicle: "Servicebil",
};

// Kinds a location of each kind may be placed in (backend PARENT_KINDS).
export const PARENT_KINDS: Record<LocationKind, readonly LocationKind[]> = {
  warehouse: [],
  vehicle: [],
  zone: ["warehouse"],
  shelf: ["warehouse", "zone"],
  bin: ["shelf"],
};

export const MOVEMENT_LABELS: Record<StockMovement["kind"], string> = {
  opening_balance: "Ingående saldo",
  receipt: "Inleverans",
  withdrawal: "Uttag",
  return: "Retur",
  transfer_in: "Flytt in",
  transfer_out: "Flytt ut",
  count_adjustment: "Avstämning",
  tracking_change: "Spårning ändrad",
  stock_count: "Inventering",
};

// Limit of the backend's LocationCode.
export const MAX_LOCATION_CODE_LENGTH = 30;

export function isActive(location: Pick<StockLocation, "archived_at">): boolean {
  return location.archived_at === null;
}

/** "14B – Hylla 14B", or the code alone when the name repeats it. */
export function locationLabel(location: Pick<StockLocation, "code" | "name">): string {
  return location.name.trim().toUpperCase() === location.code ? location.name : `${location.code} – ${location.name}`;
}

export function defaultLocation(locations: StockLocation[]): StockLocation | undefined {
  return locations.find((location) => location.is_default && isActive(location));
}

/** The user's active van. */
export function vehicleOf(locations: StockLocation[], userId: string): StockLocation | undefined {
  return locations.find(
    (location) => location.kind === "vehicle" && location.technician_id === userId && isActive(location),
  );
}

export type TreeRow = { location: StockLocation; depth: number };

const KIND_ORDER: Record<LocationKind, number> = { warehouse: 0, zone: 1, shelf: 2, bin: 3, vehicle: 4 };

function byKindThenCode(a: StockLocation, b: StockLocation): number {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.code.localeCompare(b.code, "sv", { numeric: true });
}

/**
 * The locations in tree order: each warehouse followed by what is in it,
 * the default warehouse first and vans last. Locations whose parent is not
 * in the list are shown at the top level, so nothing is ever hidden.
 */
export function treeRows(locations: StockLocation[]): TreeRow[] {
  const ids = new Set(locations.map((location) => location.id));
  const children = new Map<string | null, StockLocation[]>();
  for (const location of locations) {
    const parent = location.parent_id !== null && ids.has(location.parent_id) ? location.parent_id : null;
    const list = children.get(parent) ?? [];
    list.push(location);
    children.set(parent, list);
  }
  const rows: TreeRow[] = [];
  const visit = (parent: string | null, depth: number) => {
    const list = [...(children.get(parent) ?? [])].sort(
      (a, b) => Number(b.is_default) - Number(a.is_default) || byKindThenCode(a, b),
    );
    for (const location of list) {
      rows.push({ location, depth });
      visit(location.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** Active locations a location of `kind` may be placed in. */
export function parentChoices(locations: StockLocation[], kind: LocationKind): StockLocation[] {
  const allowed = PARENT_KINDS[kind];
  return treeRows(locations.filter(isActive))
    .map((row) => row.location)
    .filter((location) => allowed.includes(location.kind));
}

/** Why the code cannot be used, in Swedish, or "". */
export function locationCodeProblem(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "Ange en kod, t.ex. 14B eller BIL-3.";
  if (trimmed.length > MAX_LOCATION_CODE_LENGTH) {
    return `Koden får vara högst ${MAX_LOCATION_CODE_LENGTH} tecken.`;
  }
  // Tabs, line breaks, zero-width and special spaces (the backend refuses them).
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}   -   　]/u.test(trimmed)) {
    return "Koden får inte innehålla tabbar, radbrytningar eller osynliga tecken.";
  }
  return "";
}

/** Stock of the part at the location (0 when it has none there). */
export function balanceAt(part: HasBalances, locationId: string | null | undefined): number {
  if (!locationId) return 0;
  return (part.stock_balances ?? []).find((balance) => balance.location_id === locationId)?.quantity ?? 0;
}

export function flaggedAt(part: HasBalances, locationId: string | null | undefined): boolean {
  if (!locationId) return false;
  return (part.stock_balances ?? []).some((balance) => balance.location_id === locationId && balance.needs_count);
}

function activeById(locations: StockLocation[], id: string | null | undefined): StockLocation | undefined {
  const location = id ? locations.find((item) => item.id === id) : undefined;
  return location && isActive(location) ? location : undefined;
}

/** Where a receipt or count goes when none is chosen: the part's location,
 * else the company's default. */
export function locationForPart(locations: StockLocation[], part: HasHome): StockLocation | undefined {
  return activeById(locations, part.default_location_id) ?? defaultLocation(locations);
}

/** Where a withdrawal or return happens when none is chosen: the user's
 * van, else the part's location, else the company's default. */
export function locationForTaking(
  locations: StockLocation[],
  part: HasHome,
  userId: string,
): StockLocation | undefined {
  return vehicleOf(locations, userId) ?? locationForPart(locations, part);
}

/** Locations flagged for a count, with the flagged parts, in tree order. */
export function flaggedLocations(
  locations: StockLocation[],
  parts: ({ id: string } & HasBalances)[],
): { location: StockLocation; partIds: string[] }[] {
  const flagged = new Map<string, string[]>();
  for (const part of parts) {
    for (const balance of part.stock_balances ?? []) {
      if (!balance.needs_count) continue;
      const list = flagged.get(balance.location_id) ?? [];
      list.push(part.id);
      flagged.set(balance.location_id, list);
    }
  }
  return treeRows(locations)
    .map((row) => row.location)
    .filter((location) => flagged.has(location.id))
    .map((location) => ({ location, partIds: flagged.get(location.id) ?? [] }));
}
