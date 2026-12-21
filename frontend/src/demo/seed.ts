// The demo workshop, the same as backend/create_demo_data.py makes it and
// through the same rules: users, customers and machine cards, the company's
// prices, the main warehouse with zones, shelves and a van per technician,
// parts with barcodes, batches (one past its best-before date) and serial
// numbers, open work orders, an invoiced brake job, an oil change waiting
// in the billing queue and a counted stock count of zone B waiting for
// approval. All data is made up.

import type { UserRole } from "../shared/roles.ts";
import { countDetail, addEntries, addUnknown, createCount, submitCount, updateLine } from "./counts.ts";
import {
  DEMO_PASSWORD,
  emptyState,
  isoMinus,
  newId,
  nowIso,
  record,
  today,
  type Actor,
  type Customer,
  type Location,
  type Part,
  type State,
  type Tracking,
  type User,
} from "./core.ts";
import { addCharge, completeOrder, createOrder, markInvoiced, startOrder, updatePrices } from "./orders.ts";
import { createSupplier } from "./purchasing.ts";
import { balanceOf, createTransfer, createWithdrawal, defaultLocation, lotBalance, post } from "./stock.ts";

export const DEMO_USERS: [string, UserRole][] = [
  ["admin@demo.se", "customer_admin"],
  ["kontor@demo.se", "office"],
  ["lager@demo.se", "warehouse"],
  ["patrik@demo.se", "technician"],
  ["sara@demo.se", "technician"],
  ["revisor@demo.se", "viewer"],
];

// Real people invited to try the demo, each with their own password. They
// are in every copy of the demo data, also copies saved before they were
// added (addInvitedUsers).
export const INVITED_USERS: [string, UserRole, string][] = [
  ["verkmastare@agrohill.se", "workshop_manager", "Patrik123"],
];

/** Adds the invited accounts that a copy of the data does not have yet,
 * and gives an invited account the role it is invited with. */
export function addInvitedUsers(state: State): State {
  for (const [email, role, password] of INVITED_USERS) {
    const existing = state.users.find((user) => user.email === email);
    if (existing) {
      existing.role = role;
      continue;
    }
    const user: User = { id: newId(), email, role, is_active: true, password };
    state.users.push(user);
    record(state, "user.created", null, "user", user.id, { email, role, via: "demodata" });
  }
  return state;
}

const CUSTOMERS: Record<string, [string, string, string, string | null]> = {
  ekholm: ["Ekholms Åkeri AB", "070-174 06 11", "Industrivägen 4, 745 37 Enköping", "10045"],
  lindqvist: ["Lindqvist Lantbruk", "070-174 06 27", "Gammelgården 2, 749 51 Grillby", "10112"],
  byggmark: ["Bygg & Mark Norden AB", "070-174 06 45", "Kyrkogatan 18, 745 31 Enköping", null],
};

const CUSTOMER_TERMS: Record<string, Partial<Customer>> = {
  ekholm: {
    email: "ekonomi@ekholms-akeri.example",
    hourly_rate: 850,
    parts_discount_percent: 10,
    terms: "Ramavtal 2026: 30 dagar netto, 10 % rabatt på reservdelar.",
  },
};

const MACHINES: [string, string, string | null, number, string][] = [
  ["MK-1042", "Volvo L60H hjullastare", null, 2018, "ekholm"],
  ["MK-0877", "Scania R450", "KLM 482", 2016, "ekholm"],
  ["MK-1310", "John Deere 6155R", null, 2020, "lindqvist"],
  ["MK-0951", "Toyota Hilux", "BXT 19C", 2019, "byggmark"],
];

// Article, name, EAN, price, purchase price, shelf, stock, unit, minimum.
const PARTS: [string, string, string, number, number, string, number, string, number | null][] = [
  ["10-4410", "Bromsskiva fram", "7350012440107", 1450, 870, "14B", 4, "st", 2],
  ["10-4415", "Bromsbelägg sats fram", "7350012440152", 890, 520, "14B", 6, "st", 4],
  ["20-1001", "Bromsvätska DOT4 1 l", "7350012010010", 139, 64, "3A", 18, "st", 10],
  ["30-2200", "Kamremssats", "7350012220006", 2390, 1480, "16C", 2, "st", null],
  ["40-0520", "Motorolja 15W-40 20 l", "7350012405205", 1290, 780, "2A", 5, "st", 3],
  ["40-0599", "Motorolja 15W-40 lös", "7350012405991", 79, 41, "2B", 182.5, "l", 50],
  ["40-0610", "Oljefilter", "7350012406103", 245, 120, "8D", 12, "st", 6],
  ["40-0710", "Luftfilter", "7350012407100", 520, 290, "8D", 3, "st", 4],
  ["50-1212", "Hydraulslang 1/2 tum", "7350012512125", 310, 150, "11A", 25.5, "m", 10],
  ["90-0825", "Skruv M8x25", "7350012908256", 4, 1.2, "1A", 200, "st", 100],
  ["90-0001", "Glödlampa H7", "7350012900014", 65, 28, "1C", 1, "st", 2],
  ["60-3100", "Hydraulpump kugghjul", "7350012631000", 8900, 5400, "16C", 2, "st", null],
];

// Tracking, best-before, and the lots: number, days to best-before, quantity.
const LOTS: Record<string, [Tracking, boolean, [string, number | null, number][]]> = {
  "20-1001": ["batch", true, [["DOT4-2611", 40, 6], ["DOT4-2703", 150, 12]]],
  "40-0520": ["batch", true, [["OL20-2604", -5, 1], ["OL20-2701", 300, 4]]],
  "40-0599": ["batch", true, [["OL-2609", 20, 82.5], ["OL-2702", 400, 100]]],
  "60-3100": ["serial", false, [["HP-58213", null, 1], ["HP-58214", null, 1]]],
};

const ZONES: Record<string, [string, string[]]> = {
  A: ["Zon A – förbrukning", ["1A", "1C", "2A", "2B", "3A"]],
  B: ["Zon B – reservdelar", ["8D", "11A", "14B", "16C"]],
};

const VANS: [string, string, string][] = [
  ["BIL-PATRIK", "Servicebil Patrik", "patrik@demo.se"],
  ["BIL-SARA", "Servicebil Sara", "sara@demo.se"],
];

const VAN_STOCK: [string, string, number][] = [
  ["BIL-PATRIK", "10-4415", 2],
  ["BIL-PATRIK", "20-1001", 2],
  ["BIL-PATRIK", "40-0610", 4],
  ["BIL-PATRIK", "90-0825", 50],
  ["BIL-SARA", "40-0610", 2],
  ["BIL-SARA", "40-0710", 1],
  ["BIL-SARA", "40-0599", 20],
];

// Suppliers (fictional) and the parts they deliver: article -> supplier,
// the supplier's number, max level, days to deliver.
const SUPPLIERS: [string, string | null, string | null][] = [
  ["Nordisk Fordonsdel AB", "48120", "order@fordonsdel.example"],
  ["Smörjteknik i Skåne", null, "order@smorjteknik.example"],
  ["Hydraulcenter Syd", "HS-2231", null],
];
const PART_SUPPLIERS: Record<string, [string, string, number, number]> = {
  "10-4410": ["Nordisk Fordonsdel AB", "NF-BS-4410", 4, 3],
  "10-4415": ["Nordisk Fordonsdel AB", "NF-BB-4415", 8, 3],
  "40-0610": ["Nordisk Fordonsdel AB", "NF-OF-610", 12, 2],
  "40-0710": ["Nordisk Fordonsdel AB", "NF-LF-710", 8, 2],
  "90-0001": ["Nordisk Fordonsdel AB", "NF-H7", 10, 2],
  "20-1001": ["Smörjteknik i Skåne", "ST-DOT4-1", 24, 5],
  "40-0520": ["Smörjteknik i Skåne", "ST-1540-20", 6, 5],
  "40-0599": ["Smörjteknik i Skåne", "ST-1540-BULK", 200, 7],
  "50-1212": ["Hydraulcenter Syd", "HC-12-SL", 40, 4],
};

// How much each van should carry: van, article, min, max.
const VAN_LEVELS: [string, string, number, number][] = [
  ["BIL-PATRIK", "40-0610", 2, 6],
  ["BIL-PATRIK", "10-4415", 2, 4],
  ["BIL-PATRIK", "90-0825", 60, 100],
  ["BIL-PATRIK", "90-0001", 2, 4],
  ["BIL-SARA", "40-0610", 2, 6],
  ["BIL-SARA", "40-0710", 1, 3],
];

// Parts the office planned on open jobs: tomorrow's hydraulic job shows on
// the pick list.
const PLANNED_PARTS: [string, string, number][] = [
  ["1002", "50-1212", 3],
  ["1002", "90-0825", 8],
];

const PACKAGES: [string, string, string, number][] = [["90-0825", "7350012908997", "ask", 100]];

const COUNT_NAME = "Inventering zon B";
const COUNT_DIFFERENCES: Record<string, [number, string]> = {
  "40-0710": [1, "shrinkage"],
  "50-1212": [24, "damaged"],
};
const COUNT_UNKNOWN: [string, string, number] = ["11A", "Blå hydraulslang utan etikett, ca 3 m", 3];

const ORDERS: [string, string, string | null, string, number | null][] = [
  ["MK-0877", "Gnissel från bromsar fram. Kontrollera skivor och belägg.", "patrik@demo.se", "high", 0],
  ["MK-1310", "Läckage hydraulik vid trepunktslyft.", "patrik@demo.se", "normal", 1],
  ["MK-0951", "Service 90 000 km och byt glödlampa halvljus vänster.", "sara@demo.se", "normal", 0],
  ["MK-1042", "Varningslampa luftfilter lyser.", null, "low", null],
  ["MK-1042", "Skopan sjunker när maskinen står. Kunden står still.", null, "urgent", 0],
];

type DoneJob = {
  orderNumber: string;
  machine: string;
  technician: string;
  description: string;
  parts: [string, number][];
  charges: [string, number, string | null][];
  minutes: number;
  workText: string;
  invoiced: boolean;
};

const DONE_JOBS: DoneJob[] = [
  {
    orderNumber: "1000",
    machine: "MK-0877",
    technician: "patrik@demo.se",
    description: "Bromsbelägg fram slitna enligt besiktningen.",
    parts: [["10-4415", 1]],
    charges: [["travel_time", 0.5, "Industrivägen 4 tur och retur"]],
    minutes: 72,
    workText: "Bytt bromsbelägg fram. Skivorna mätta till 26,2 mm, inom gränsen.",
    invoiced: true,
  },
  {
    orderNumber: "1006",
    machine: "MK-1310",
    technician: "sara@demo.se",
    description: "Oljebyte motor, kunden vill ha det gjort på gården.",
    parts: [["40-0610", 1], ["40-0599", 12.5]],
    charges: [["travel_time", 1, "Grillby tur och retur"], ["callout", 1, null], ["mileage", 46, null]],
    minutes: 50,
    workText: "Bytt motorolja (12,5 l 15W-40) och oljefilter. Inga läckage vid provkörning.",
    invoiced: false,
  },
];

function actor(user: User): Actor {
  return { user, role: user.role, id: user.id };
}

function location(state: State, values: Pick<Location, "kind" | "code" | "name" | "parent_id" | "technician_id" | "created_by">): Location {
  const created: Location = {
    ...values, id: newId(), is_default: false, created_at: nowIso(), archived_at: null, archived_by: null,
  };
  state.locations.push(created);
  return created;
}

function doneJob(state: State, job: DoneJob, technician: User, office: User, machineId: string, parts: Map<string, Part>) {
  const order = createOrder(state, {
    order_number: job.orderNumber, description: job.description, machine_id: machineId, assigned_to: technician.id,
  });
  startOrder(state, actor(technician), order.id, {});
  for (const [article, quantity] of job.parts) {
    createWithdrawal(state, technician.id, { part_id: parts.get(article)?.id, work_order_id: order.id, quantity });
  }
  for (const [kind, quantity, note] of job.charges) {
    addCharge(state, actor(technician), order.id, { kind, quantity, note });
  }
  const session = state.sessions.find((item) => item.work_order_id === order.id && item.ended_at === null);
  if (session?.started_at) session.started_at = isoMinus(session.started_at, job.minutes * 60_000);
  completeOrder(state, actor(technician), order.id, { work_text: job.workText });
  if (job.invoiced) markInvoiced(state, actor(office), order.id);
}

function countZoneB(state: State, counter: User, zoneId: string, unknownPlace: string) {
  const count = createCount(state, counter.id, { name: COUNT_NAME, kind: "full", location_id: zoneId });
  const lines = state.countLines.filter((line) => line.count_id === count.id);
  const entries: { line_id: string; quantity: number }[] = [];
  const reasons = new Map<string, string>();
  for (const line of lines) {
    const article = state.parts.find((part) => part.id === line.part_id)?.article_number ?? "";
    const difference = COUNT_DIFFERENCES[article];
    let quantity: number;
    if (difference) {
      quantity = difference[0];
      reasons.set(line.id, difference[1]);
    } else if (line.lot_id) {
      quantity = lotBalance(state, line.part_id, line.location_id, line.lot_id);
    } else {
      quantity = balanceOf(state, line.part_id, line.location_id);
    }
    entries.push({ line_id: line.id, quantity });
  }
  addEntries(state, counter.id, count.id, { entries }, false);
  for (const [lineId, reason] of reasons) updateLine(state, count.id, lineId, { reason }, false);
  const [, description, quantity] = COUNT_UNKNOWN;
  addUnknown(state, counter.id, count.id, { location_id: unknownPlace, description, quantity });
  submitCount(state, counter.id, count.id);
  // The detail is built once so a mistake in the data shows here, not later.
  countDetail(state, count.id, counter.id, false);
}

/** A fresh demo workshop. */
export function seedState(): State {
  const state = emptyState();

  const users = new Map<string, User>();
  for (const [email, role] of DEMO_USERS) {
    const user: User = { id: newId(), email, role, is_active: true, password: DEMO_PASSWORD };
    state.users.push(user);
    users.set(email, user);
    record(state, "user.created", null, "user", user.id, { email, role, via: "demodata" });
  }
  addInvitedUsers(state);
  const userOf = (email: string): User => {
    const user = users.get(email);
    if (!user) throw new Error(`No demo user ${email}`);
    return user;
  };

  const customers = new Map<string, Customer>();
  for (const [key, [name, phone, address, number]] of Object.entries(CUSTOMERS)) {
    const terms = CUSTOMER_TERMS[key] ?? {};
    const customer: Customer = {
      id: newId(), name, phone, address, customer_number: number,
      email: terms.email ?? null, org_number: null,
      hourly_rate: terms.hourly_rate ?? null,
      parts_discount_percent: terms.parts_discount_percent ?? 0,
      terms: terms.terms ?? null,
      archived_at: null, archived_by: null, created_at: nowIso(),
    };
    state.customers.push(customer);
    customers.set(key, customer);
  }

  const machines = new Map<string, string>();
  for (const [number, model, registration, year, owner] of MACHINES) {
    const id = newId();
    state.machines.push({
      id, machine_number: number, model, registration_number: registration, year,
      customer_id: customers.get(owner)?.id ?? "", notes: null, archived_at: null, archived_by: null, created_at: nowIso(),
    });
    machines.set(number, id);
  }

  const office = userOf("kontor@demo.se");
  const warehouseWorker = userOf("lager@demo.se");
  updatePrices(state, office.id, { hourly_rate: 895, travel_rate: null, callout_fee: 495, mileage_rate: 6.5, vat_percent: 25 });

  const main = defaultLocation(state);
  const places = new Map<string, Location>();
  const zones = new Map<string, Location>();
  for (const [code, [name, shelves]] of Object.entries(ZONES)) {
    const zone = location(state, { kind: "zone", code, name, parent_id: main.id, technician_id: null, created_by: warehouseWorker.id });
    zones.set(code, zone);
    for (const shelf of shelves) {
      places.set(shelf, location(state, {
        kind: "shelf", code: shelf, name: `Hylla ${shelf}`, parent_id: zone.id, technician_id: null, created_by: warehouseWorker.id,
      }));
    }
  }
  for (const [code, name, technician] of VANS) {
    places.set(code, location(state, {
      kind: "vehicle", code, name, parent_id: null, technician_id: userOf(technician).id, created_by: warehouseWorker.id,
    }));
  }
  const place = (code: string): Location => {
    const found = places.get(code);
    if (!found) throw new Error(`No demo location ${code}`);
    return found;
  };

  const suppliers = new Map<string, string>();
  for (const [name, customerNumber, email] of SUPPLIERS) {
    const supplier = createSupplier(state, { name, customer_number: customerNumber, email });
    suppliers.set(name, supplier.id);
  }

  const parts = new Map<string, Part>();
  for (const [article, name, barcode, unitPrice, purchase, shelf, stock, unit, minimum] of PARTS) {
    const [tracking, bestBefore, lotRows] = LOTS[article] ?? ["none", false, []];
    const [supplierName, supplierNumber, maximum, leadTime] = PART_SUPPLIERS[article] ?? [null, null, null, null];
    const part: Part = {
      id: newId(), article_number: article, name, description: null, unit, whole_units: unit === "st",
      unit_price: unitPrice, purchase_price: purchase, min_level: minimum, max_level: maximum,
      supplier_id: supplierName ? suppliers.get(supplierName) ?? null : null, supplier_article_number: supplierNumber,
      lead_time_days: leadTime, default_location_id: place(shelf).id,
      tracking, tracks_best_before: bestBefore, image: null, image_file: null, created_at: nowIso(),
    };
    state.parts.push(part);
    parts.set(article, part);
    if (lotRows.length === 0) {
      post(state, { part_id: part.id, location_id: place(shelf).id, kind: "opening_balance", quantity: stock, user_id: warehouseWorker.id });
    }
    for (const [number, days, quantity] of lotRows) {
      const lot = {
        id: newId(), part_id: part.id, number, best_before: days === null ? null : today(days),
        created_by: warehouseWorker.id, created_at: nowIso(),
      };
      state.lots.push(lot);
      post(state, {
        part_id: part.id, location_id: place(shelf).id, kind: "opening_balance", quantity, user_id: warehouseWorker.id, lot_id: lot.id,
      });
    }
    state.partNumbers.push({
      id: newId(), sequence: state.partNumbers.length + 1, part_id: part.id, number: article, kind: "primary", note: null,
      created_by: office.id, created_at: nowIso(), retired_at: null, retired_by: null,
    });
    state.barcodes.push({
      id: newId(), part_id: part.id, code: barcode, symbology: "ean13", package: null, factor: 1, created_by: office.id, created_at: nowIso(),
    });
  }
  const partOf = (article: string): Part => {
    const found = parts.get(article);
    if (!found) throw new Error(`No demo part ${article}`);
    return found;
  };
  for (const [article, barcode, packageName, factor] of PACKAGES) {
    state.barcodes.push({
      id: newId(), part_id: partOf(article).id, code: barcode, symbology: "ean13", package: packageName, factor,
      created_by: office.id, created_at: nowIso(),
    });
  }
  for (const [van, article, quantity] of VAN_STOCK) {
    const part = partOf(article);
    createTransfer(state, warehouseWorker.id, newId(), {
      part_id: part.id, from_location_id: part.default_location_id, to_location_id: place(van).id, quantity,
    });
  }

  for (const [van, article, minimum, maximum] of VAN_LEVELS) {
    state.locationLevels.push({ location_id: place(van).id, part_id: partOf(article).id, min_level: minimum, max_level: maximum });
  }

  ORDERS.forEach(([machine, description, technician, priority, plannedIn], index) => {
    createOrder(state, {
      order_number: String(1001 + index), description, machine_id: machines.get(machine),
      assigned_to: technician ? userOf(technician).id : null, priority,
      planned_date: plannedIn === null ? null : today(plannedIn),
    });
  });
  for (const [number, article, quantity] of PLANNED_PARTS) {
    const order = state.workOrders.find((item) => item.order_number === number);
    if (!order) throw new Error(`No demo order ${number}`);
    state.plannedParts.push({ work_order_id: order.id, part_id: partOf(article).id, quantity, created_at: nowIso() });
  }
  for (const job of DONE_JOBS) {
    doneJob(state, job, userOf(job.technician), office, machines.get(job.machine) ?? "", parts);
  }
  const zoneB = zones.get("B");
  if (!zoneB) throw new Error("No demo zone B");
  countZoneB(state, warehouseWorker, zoneB.id, place(COUNT_UNKNOWN[0]).id);
  return state;
}
