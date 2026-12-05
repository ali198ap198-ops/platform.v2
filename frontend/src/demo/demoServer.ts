// The backend's workshop API, played in the browser for the demo build
// (VITE_DEMO=1). It mirrors backend/app/workshop/ closely enough to try the
// whole flow without a server; the real backend stays the authority.
// All data is made up.

export type DemoRole = "customer_admin" | "technician" | "viewer";

type User = { id: string; email: string; role: DemoRole };
type Customer = { id: string; name: string; phone: string | null; address: string | null; created_at: string };
type Machine = {
  id: string;
  machine_number: string;
  model: string;
  registration_number: string | null;
  year: number | null;
  customer_id: string;
  notes: string | null;
  created_at: string;
};
type PartNumber = {
  id: string;
  part_id: string;
  number: string;
  normalized_number: string;
  kind: "primary" | "alias";
  note: string | null;
  created_by: string | null;
  created_at: string;
  retired_at: string | null;
  retired_by: string | null;
};
type Part = {
  id: string;
  article_number: string;
  name: string;
  description: string | null;
  stock_quantity: number;
  unit_price: number;
  location: string | null;
  needs_count: boolean;
  created_at: string;
  numbers: PartNumber[];
};
type WorkOrder = {
  id: string;
  order_number: string;
  description: string | null;
  status: "open" | "in_progress" | "paused" | "completed" | "invoiced";
  created_at: string;
  machine_id: string | null;
  assigned_to: string | null;
  work_text: string | null;
  timer_started_at: string | null;
  worked_seconds: number;
  billed_hours: number | null;
  completed_at: string | null;
  completed_by: string | null;
  invoiced_at: string | null;
  invoiced_by: string | null;
};
type Movement = {
  id: string;
  part_id: string;
  work_order_id: string;
  user_id: string;
  quantity: number;
  created_at: string;
};
type Withdrawal = Movement & { shortfall: number };
type Receipt = {
  id: string;
  part_id: string;
  user_id: string;
  quantity: number;
  reference: string | null;
  work_order_id: string | null;
  created_at: string;
};
type Reconciliation = {
  id: string;
  part_id: string;
  expected_quantity: number;
  actual_quantity: number;
  status: "pending" | "approved" | "rejected";
  notes: string | null;
  created_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
};

export type DemoState = {
  version: 1;
  users: User[];
  customers: Customer[];
  machines: Machine[];
  parts: Part[];
  workOrders: WorkOrder[];
  withdrawals: Withdrawal[];
  returns: Movement[];
  receipts: Receipt[];
  reconciliations: Reconciliation[];
};

export const DEMO_PASSWORD = "Demo1234!";
const HOURLY_RATE = 895;
const CLOSED = ["completed", "invoiced"];
const WORK_ORDER_CLOSED = "The work order is completed. Reopen it first.";

let counter = 0;
function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    counter += 1;
    return `demo-${Date.now().toString(36)}-${counter}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

const nowIso = () => new Date().toISOString();
const daysAgo = (days: number, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

// ---------- demo data (same as backend/create_demo_data.py, plus history) ----------

export function seedState(): DemoState {
  const created = daysAgo(120);
  const users: User[] = [
    { id: newId(), email: "kontor@demo.se", role: "customer_admin" },
    { id: newId(), email: "patrik@demo.se", role: "technician" },
    { id: newId(), email: "sara@demo.se", role: "technician" },
  ];
  const byEmail = (email: string) => users.find((u) => u.email === email)!.id;

  const customerRows: [string, string, string, string][] = [
    ["ekholm", "Ekholms Åkeri AB", "070-174 06 11", "Industrivägen 4, 745 37 Enköping"],
    ["lindqvist", "Lindqvist Lantbruk", "070-174 06 27", "Gammelgården 2, 749 51 Grillby"],
    ["byggmark", "Bygg & Mark Norden AB", "070-174 06 45", "Kyrkogatan 18, 745 31 Enköping"],
  ];
  const customerIds: Record<string, string> = {};
  const customers = customerRows.map(([key, name, phone, address]) => {
    customerIds[key] = newId();
    return { id: customerIds[key], name, phone, address, created_at: created };
  });

  const machineRows: [string, string, string | null, number, string][] = [
    ["MK-1042", "Volvo L60H hjullastare", null, 2018, "ekholm"],
    ["MK-0877", "Scania R450", "KLM 482", 2016, "ekholm"],
    ["MK-1310", "John Deere 6155R", null, 2020, "lindqvist"],
    ["MK-0951", "Toyota Hilux", "BXT 19C", 2019, "byggmark"],
  ];
  const machineIds: Record<string, string> = {};
  const machines = machineRows.map(([number, model, reg, year, owner]) => {
    machineIds[number] = newId();
    return {
      id: machineIds[number],
      machine_number: number,
      model,
      registration_number: reg,
      year,
      customer_id: customerIds[owner],
      notes: null,
      created_at: created,
    };
  });

  const office = byEmail("kontor@demo.se");
  const partRows: [string, string, string, number, string, number][] = [
    ["10-4410", "Bromsskiva fram", "7350012440109", 1450, "14B", 4],
    ["10-4415", "Bromsbelägg sats fram", "7350012440154", 890, "14B", 6],
    ["20-1001", "Bromsvätska DOT4 1 l", "7350012010012", 139, "3A", 18],
    ["30-2200", "Kamremssats", "7350012220006", 2390, "16C", 2],
    ["40-0520", "Motorolja 15W-40 20 l", "7350012405203", 1290, "2A", 5],
    ["40-0610", "Oljefilter", "7350012406101", 245, "8D", 12],
    ["40-0710", "Luftfilter", "7350012407108", 520, "8D", 3],
    ["50-1212", "Hydraulslang 1/2 tum per meter", "7350012512126", 310, "11A", 25],
    ["90-0825", "Skruv M8x25", "7350012908257", 4, "1A", 200],
    ["90-0001", "Glödlampa H7", "7350012900015", 65, "1C", 1],
  ];
  const parts: Part[] = partRows.map(([article, name, barcode, price, shelf, stock]) => {
    const id = newId();
    const number = (value: string, kind: "primary" | "alias", note: string | null): PartNumber => ({
      id: newId(),
      part_id: id,
      number: value,
      normalized_number: normalize(value),
      kind,
      note,
      created_by: office,
      created_at: created,
      retired_at: null,
      retired_by: null,
    });
    return {
      id,
      article_number: article,
      name,
      description: null,
      stock_quantity: stock,
      unit_price: price,
      location: shelf,
      needs_count: false,
      created_at: created,
      numbers: [number(article, "primary", null), number(barcode, "alias", "Streckkod")],
    };
  });

  const order = (
    number: string,
    machine: string,
    description: string,
    assigned: string | null,
    extra: Partial<WorkOrder> = {},
  ): WorkOrder => ({
    id: newId(),
    order_number: number,
    description,
    status: "open",
    created_at: daysAgo(1, 7),
    machine_id: machineIds[machine],
    assigned_to: assigned ? byEmail(assigned) : null,
    work_text: null,
    timer_started_at: null,
    worked_seconds: 0,
    billed_hours: null,
    completed_at: null,
    completed_by: null,
    invoiced_at: null,
    invoiced_by: null,
    ...extra,
  });

  // Earlier, invoiced jobs: the machine cards' history.
  const done = (days: number, hours: number, by: string, text: string) => ({
    status: "invoiced" as const,
    created_at: daysAgo(days + 1, 7),
    work_text: text,
    worked_seconds: hours * 3600,
    billed_hours: hours,
    completed_at: daysAgo(days, 15),
    completed_by: byEmail(by),
    invoiced_at: daysAgo(days - 1, 9),
    invoiced_by: office,
  });

  const workOrders = [
    order("0981", "MK-1042", "500-timmarsservice.", "patrik@demo.se",
      done(96, 3, "patrik@demo.se", "500-timmarsservice. Bytt motorolja, olje- och luftfilter. Smort leder.")),
    order("0994", "MK-0877", "Byt bromsbelägg bak.", "sara@demo.se",
      done(41, 1.5, "sara@demo.se", "Bytt bromsbelägg bak, skivor ok (24 mm). Provkört.")),
    order("0997", "MK-1310", "Hydraulslang lyftarm läcker.", "patrik@demo.se",
      done(18, 1.25, "patrik@demo.se", "Bytt hydraulslang vänster lyftarm, 1,5 m. Fyllt på hydraulolja.")),
    order("1001", "MK-0877", "Gnissel från bromsar fram. Kontrollera skivor och belägg.", "patrik@demo.se"),
    order("1002", "MK-1310", "Läckage hydraulik vid trepunktslyft.", "patrik@demo.se"),
    order("1003", "MK-0951", "Service 90 000 km och byt glödlampa halvljus vänster.", "sara@demo.se"),
    order("1004", "MK-1042", "Varningslampa luftfilter lyser.", null),
  ];

  // Material on the earlier jobs, so their history adds up.
  const partId = (article: string) => parts.find((p) => p.article_number === article)!.id;
  const withdrawals: Withdrawal[] = [
    [0, "40-0520", 1], [0, "40-0610", 1], [0, "40-0710", 1],
    [2, "50-1212", 2],
  ].map(([index, article, quantity]) => {
    const wo = workOrders[index as number];
    return {
      id: newId(),
      part_id: partId(article as string),
      work_order_id: wo.id,
      user_id: wo.completed_by!,
      quantity: quantity as number,
      shortfall: 0,
      created_at: wo.completed_at!,
    };
  });

  return {
    version: 1,
    users,
    customers,
    machines,
    parts,
    workOrders,
    withdrawals,
    returns: [],
    receipts: [],
    reconciliations: [],
  };
}

// ---------- helpers ----------

class HttpError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, detail: unknown) {
    super(typeof detail === "string" ? detail : "Error");
    this.status = status;
    this.detail = detail;
  }
}

const notFound = (what: string) => new HttpError(404, `${what} not found`);
const conflict = (detail: string) => new HttpError(409, detail);
const forbidden = () => new HttpError(403, "You do not have permission to perform this action");

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

const money = (value: number) => value.toFixed(2);
const billable = (seconds: number) => Math.max(1, Math.ceil(seconds / 900)) / 4;

function elapsed(wo: WorkOrder): number {
  let seconds = wo.worked_seconds;
  if (wo.timer_started_at) seconds += Math.max(0, Math.floor((Date.now() - Date.parse(wo.timer_started_at)) / 1000));
  return seconds;
}

function stopClock(wo: WorkOrder) {
  if (wo.timer_started_at) {
    wo.worked_seconds = elapsed(wo);
    wo.timer_started_at = null;
  }
}

type Permission = "view" | "manage" | "withdraw";
function require(user: User, permission: Permission) {
  const ok =
    permission === "view" ||
    (permission === "manage" && user.role === "customer_admin") ||
    (permission === "withdraw" && (user.role === "customer_admin" || user.role === "technician"));
  if (!ok) throw forbidden();
}

function str(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function positiveInt(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(422, [{ msg: "Antalet måste vara ett heltal större än 0." }]);
  }
  return n;
}

// ---------- the API ----------

export type DemoResponse = { status: number; body: unknown };

export function handle(
  state: DemoState,
  method: string,
  rawPath: string,
  body: Record<string, unknown>,
  token: string | null,
): { response: DemoResponse; changed: boolean } {
  try {
    const result = route(state, method.toUpperCase(), rawPath.split("?")[0], body, token);
    return { response: { status: result.status ?? 200, body: result.body }, changed: result.changed ?? false };
  } catch (err) {
    if (err instanceof HttpError) return { response: { status: err.status, body: { detail: err.detail } }, changed: false };
    return { response: { status: 500, body: { detail: "Internal error in the demo" } }, changed: false };
  }
}

type Result = { status?: number; body: unknown; changed?: boolean };

function route(
  state: DemoState,
  method: string,
  path: string,
  body: Record<string, unknown>,
  token: string | null,
): Result {
  if (method === "POST" && path === "/auth/login") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const user = state.users.find((u) => u.email === email);
    if (!user || body.password !== DEMO_PASSWORD) throw new HttpError(401, "Incorrect email or password");
    return { body: { access_token: `demo.${user.id}`, token_type: "bearer" } };
  }

  const user = state.users.find((u) => token === `demo.${u.id}`);
  if (!user) throw new HttpError(401, "Not authenticated");

  if (method === "GET" && path === "/auth/me") {
    return { body: { id: user.id, email: user.email, role: user.role, tenant_id: "demoverkstad", is_active: true } };
  }

  // The AI and the user admin need the real platform.
  if (path.startsWith("/conversations") || path.startsWith("/knowledge")) {
    if (method === "GET") return { body: [] };
    throw new HttpError(503, "AI-assistenten finns inte i demoversionen.");
  }
  if (path.startsWith("/users")) {
    if (method === "GET") {
      return { body: state.users.map((u) => ({ ...u, tenant_id: "demoverkstad", is_active: true })) };
    }
    throw new HttpError(503, "Användare kan inte ändras i demoversionen.");
  }

  if (!path.startsWith("/workshop/")) throw notFound("Page");
  const segments = path.slice("/workshop/".length).split("/");
  const [resource, id, action] = segments;
  const at = nowIso();

  const findWorkOrder = (woId: unknown) => {
    const wo = state.workOrders.find((w) => w.id === woId);
    if (!wo) throw notFound("Work order");
    return wo;
  };
  const findPart = (partId: unknown) => {
    const part = state.parts.find((p) => p.id === partId);
    if (!part) throw notFound("Part");
    return part;
  };
  const mayWorkOn = (wo: WorkOrder) => {
    if (user.role === "technician" && wo.assigned_to !== null && wo.assigned_to !== user.id) {
      throw new HttpError(403, "The work order is assigned to another technician");
    }
  };
  const checkAssignee = (assignee: unknown) => {
    if (assignee === null || assignee === undefined || assignee === "") return null;
    const person = state.users.find((u) => u.id === assignee && u.role !== "viewer");
    if (!person) throw new HttpError(422, "The assignee must be an active technician in your company");
    return person.id;
  };

  switch (resource) {
    case "technicians":
      require(user, "view");
      return { body: state.users.filter((u) => u.role !== "viewer").map(({ id: uid, email }) => ({ id: uid, email })) };

    case "users":
      require(user, "view");
      return { body: state.users.map(({ id: uid, email }) => ({ id: uid, email })) };

    case "customers":
      if (method === "GET") {
        require(user, "view");
        return { body: state.customers };
      }
      if (method === "POST") {
        require(user, "manage");
        const name = str(body.name);
        if (!name) throw new HttpError(422, [{ msg: "Namn krävs." }]);
        const customer = { id: newId(), name, phone: str(body.phone), address: str(body.address), created_at: at };
        state.customers.push(customer);
        return { status: 201, body: customer, changed: true };
      }
      break;

    case "machines":
      if (method === "GET") {
        require(user, "view");
        return { body: state.machines };
      }
      if (method === "POST") {
        require(user, "manage");
        const number = str(body.machine_number);
        const model = str(body.model);
        if (!number || !model) throw new HttpError(422, [{ msg: "MK-nummer och modell krävs." }]);
        if (!state.customers.some((c) => c.id === body.customer_id)) throw notFound("Customer");
        if (state.machines.some((m) => normalize(m.machine_number) === normalize(number))) {
          throw conflict("Machine number already exists");
        }
        const machine: Machine = {
          id: newId(),
          machine_number: number,
          model,
          registration_number: str(body.registration_number),
          year: body.year ? Number(body.year) : null,
          customer_id: String(body.customer_id),
          notes: str(body.notes),
          created_at: at,
        };
        state.machines.push(machine);
        return { status: 201, body: machine, changed: true };
      }
      break;

    case "work-orders":
      return workOrders(state, user, method, id, action, body, at, { findWorkOrder, mayWorkOn, checkAssignee });

    case "parts":
      return partsRoute(state, user, method, segments.slice(1), body, at, findPart);

    case "withdrawals":
      if (method === "GET") {
        require(user, "view");
        return { body: [...state.withdrawals].reverse() };
      }
      if (method === "POST") {
        require(user, "withdraw");
        const quantity = positiveInt(body.quantity);
        const part = findPart(body.part_id);
        const wo = findWorkOrder(body.work_order_id);
        if (CLOSED.includes(wo.status)) throw conflict(WORK_ORDER_CLOSED);
        const covered = Math.min(quantity, part.stock_quantity);
        const shortfall = quantity - covered;
        part.stock_quantity -= covered;
        if (shortfall > 0) part.needs_count = true;
        const withdrawal = {
          id: newId(),
          part_id: part.id,
          work_order_id: wo.id,
          user_id: user.id,
          quantity,
          shortfall,
          created_at: at,
        };
        state.withdrawals.push(withdrawal);
        return { status: 201, body: withdrawal, changed: true };
      }
      break;

    case "returns":
      if (method === "POST") {
        require(user, "withdraw");
        const quantity = positiveInt(body.quantity);
        const part = findPart(body.part_id);
        const wo = findWorkOrder(body.work_order_id);
        if (CLOSED.includes(wo.status)) throw conflict(WORK_ORDER_CLOSED);
        const onOrder = netQuantities(state, wo.id).get(part.id) ?? 0;
        if (quantity > onOrder) throw conflict(`Only ${onOrder} of this part is on the work order`);
        part.stock_quantity += quantity;
        const ret = { id: newId(), part_id: part.id, work_order_id: wo.id, user_id: user.id, quantity, created_at: at };
        state.returns.push(ret);
        return { status: 201, body: ret, changed: true };
      }
      break;

    case "receipts":
      if (method === "GET") {
        require(user, "view");
        return { body: [...state.receipts].reverse() };
      }
      if (method === "POST") {
        require(user, "manage");
        const quantity = positiveInt(body.quantity);
        const part = findPart(body.part_id);
        const wo = body.work_order_id ? findWorkOrder(body.work_order_id) : null;
        if (wo && CLOSED.includes(wo.status)) throw conflict(WORK_ORDER_CLOSED);
        const location = str(body.location);
        if (location) part.location = location.toUpperCase();
        const receipt: Receipt = {
          id: newId(),
          part_id: part.id,
          user_id: user.id,
          quantity,
          reference: str(body.reference),
          work_order_id: wo?.id ?? null,
          created_at: at,
        };
        state.receipts.push(receipt);
        if (wo) {
          // Straight onto the work order: in and out at once, stock unchanged.
          state.withdrawals.push({
            id: newId(), part_id: part.id, work_order_id: wo.id, user_id: user.id, quantity, shortfall: 0, created_at: at,
          });
        } else {
          part.stock_quantity += quantity;
        }
        return { status: 201, body: receipt, changed: true };
      }
      break;

    case "reconciliations":
      if (method === "GET" && !id) {
        require(user, "view");
        return { body: [...state.reconciliations].reverse() };
      }
      if (method === "POST" && !id) {
        require(user, "manage");
        const part = findPart(body.part_id);
        const actual = Number(body.actual_quantity);
        if (!Number.isInteger(actual) || actual < 0) throw new HttpError(422, [{ msg: "Ange ett heltal, 0 eller mer." }]);
        const rec: Reconciliation = {
          id: newId(),
          part_id: part.id,
          expected_quantity: part.stock_quantity,
          actual_quantity: actual,
          status: "pending",
          notes: str(body.notes),
          created_by: user.id,
          reviewed_by: null,
          reviewed_at: null,
          created_at: at,
        };
        state.reconciliations.push(rec);
        return { status: 201, body: rec, changed: true };
      }
      if (method === "POST" && id && action === "review") {
        require(user, "manage");
        const rec = state.reconciliations.find((r) => r.id === id);
        if (!rec) throw notFound("Reconciliation");
        if (rec.status !== "pending") throw conflict("Reconciliation has already been reviewed");
        const part = findPart(rec.part_id);
        if (body.decision === "approved") {
          if (part.stock_quantity !== rec.expected_quantity) {
            throw conflict("Stock has changed since the count was recorded. Create a new reconciliation.");
          }
          part.stock_quantity = rec.actual_quantity;
          part.needs_count = false;
          rec.status = "approved";
        } else {
          rec.status = "rejected";
        }
        rec.reviewed_by = user.id;
        rec.reviewed_at = at;
        return { body: rec, changed: true };
      }
      break;
  }
  throw new HttpError(405, "Method Not Allowed");
}

function netQuantities(state: DemoState, workOrderId: string): Map<string, number> {
  const net = new Map<string, number>();
  for (const w of state.withdrawals) {
    if (w.work_order_id === workOrderId) net.set(w.part_id, (net.get(w.part_id) ?? 0) + w.quantity);
  }
  for (const r of state.returns) {
    if (r.work_order_id === workOrderId) net.set(r.part_id, (net.get(r.part_id) ?? 0) - r.quantity);
  }
  return net;
}

function workOrderJson(wo: WorkOrder) {
  return { ...wo, billed_hours: wo.billed_hours === null ? null : money(wo.billed_hours) };
}

function workOrders(
  state: DemoState,
  user: User,
  method: string,
  id: string | undefined,
  action: string | undefined,
  body: Record<string, unknown>,
  at: string,
  h: {
    findWorkOrder: (id: unknown) => WorkOrder;
    mayWorkOn: (wo: WorkOrder) => void;
    checkAssignee: (assignee: unknown) => string | null;
  },
): Result {
  if (!id) {
    if (method === "GET") {
      require(user, "view");
      return { body: [...state.workOrders].reverse().map(workOrderJson) };
    }
    if (method === "POST") {
      require(user, "manage");
      let number = str(body.order_number);
      if (number && state.workOrders.some((w) => w.order_number === number)) throw conflict("Work order already exists");
      if (!number) {
        const numeric = state.workOrders.map((w) => Number(w.order_number)).filter(Number.isFinite);
        number = String(Math.max(1000, ...numeric) + 1);
      }
      if (body.machine_id && !state.machines.some((m) => m.id === body.machine_id)) throw notFound("Machine");
      const wo: WorkOrder = {
        id: newId(),
        order_number: number,
        description: str(body.description),
        status: "open",
        created_at: at,
        machine_id: (body.machine_id as string) || null,
        assigned_to: h.checkAssignee(body.assigned_to),
        work_text: null,
        timer_started_at: null,
        worked_seconds: 0,
        billed_hours: null,
        completed_at: null,
        completed_by: null,
        invoiced_at: null,
        invoiced_by: null,
      };
      state.workOrders.push(wo);
      return { status: 201, body: workOrderJson(wo), changed: true };
    }
  }

  const wo = h.findWorkOrder(id);

  if (!action && method === "GET") {
    require(user, "view");
    return { body: detail(state, wo) };
  }

  if (!action && method === "PATCH") {
    require(user, "withdraw");
    const office = ["description", "assigned_to", "billed_hours"].filter((k) => k in body);
    if (office.length && user.role !== "customer_admin") {
      throw new HttpError(403, "Only the office can change " + office.sort().join(", "));
    }
    if (user.role === "technician") h.mayWorkOn(wo);
    if ("work_text" in body || "description" in body || "assigned_to" in body) {
      if (wo.status === "invoiced") throw conflict("The work order is already invoiced");
    }
    if ("work_text" in body) wo.work_text = str(body.work_text);
    if ("description" in body) wo.description = str(body.description);
    if ("assigned_to" in body) wo.assigned_to = h.checkAssignee(body.assigned_to);
    if ("billed_hours" in body) {
      if (wo.status !== "completed") throw conflict("Hours can be adjusted when the job is completed and not yet invoiced");
      const hours = Number(body.billed_hours);
      if (!Number.isFinite(hours) || hours < 0 || hours > 9999) throw new HttpError(422, "billed_hours must be a number");
      wo.billed_hours = Math.round(hours * 100) / 100;
    }
    return { body: workOrderJson(wo), changed: true };
  }

  if (method !== "POST") throw new HttpError(405, "Method Not Allowed");

  switch (action) {
    case "start":
      require(user, "withdraw");
      h.mayWorkOn(wo);
      if (CLOSED.includes(wo.status)) throw conflict(WORK_ORDER_CLOSED);
      if (wo.assigned_to === null) wo.assigned_to = user.id;
      if (!wo.timer_started_at) wo.timer_started_at = at;
      wo.status = "in_progress";
      return { body: workOrderJson(wo), changed: true };
    case "pause":
      require(user, "withdraw");
      h.mayWorkOn(wo);
      if (CLOSED.includes(wo.status)) throw conflict(WORK_ORDER_CLOSED);
      stopClock(wo);
      wo.status = "paused";
      return { body: workOrderJson(wo), changed: true };
    case "complete":
      require(user, "withdraw");
      h.mayWorkOn(wo);
      if (CLOSED.includes(wo.status)) throw conflict("The work order is already completed");
      stopClock(wo);
      if (body.work_text !== undefined && body.work_text !== null) wo.work_text = str(body.work_text);
      wo.billed_hours = billable(wo.worked_seconds);
      wo.status = "completed";
      wo.completed_at = at;
      wo.completed_by = user.id;
      return { body: workOrderJson(wo), changed: true };
    case "reopen":
      require(user, "manage");
      if (wo.status !== "completed") throw conflict("Only a completed, not yet invoiced work order can be reopened");
      wo.status = "paused";
      wo.billed_hours = null;
      wo.completed_at = null;
      wo.completed_by = null;
      return { body: workOrderJson(wo), changed: true };
    case "invoiced":
      require(user, "manage");
      if (wo.status !== "completed") throw conflict("Only a completed work order can be invoiced");
      wo.status = "invoiced";
      wo.invoiced_at = at;
      wo.invoiced_by = user.id;
      return { body: workOrderJson(wo), changed: true };
  }
  throw new HttpError(405, "Method Not Allowed");
}

function detail(state: DemoState, wo: WorkOrder) {
  const machine = wo.machine_id ? state.machines.find((m) => m.id === wo.machine_id) ?? null : null;
  const customer = machine ? state.customers.find((c) => c.id === machine.customer_id) ?? null : null;
  const history = machine
    ? state.workOrders
        .filter((w) => w.machine_id === machine.id && w.id !== wo.id && CLOSED.includes(w.status))
        .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
        .map((w) => ({
          work_order_id: w.id,
          order_number: w.order_number,
          completed_at: w.completed_at,
          text: w.work_text || w.description,
        }))
    : [];

  const lines = [];
  for (const [partId, quantity] of netQuantities(state, wo.id)) {
    const part = state.parts.find((p) => p.id === partId);
    if (!part || quantity <= 0) continue;
    lines.push({
      part_id: part.id,
      article_number: part.article_number,
      name: part.name,
      location: part.location,
      quantity,
      unit_price: money(part.unit_price),
      amount: money(part.unit_price * quantity),
      _amount: part.unit_price * quantity,
    });
  }
  lines.sort((a, b) => a.name.localeCompare(b.name, "sv"));

  const hours = wo.billed_hours ?? billable(elapsed(wo));
  const partsAmount = lines.reduce((sum, line) => sum + line._amount, 0);
  const labor = hours * HOURLY_RATE;
  return {
    work_order: workOrderJson(wo),
    customer,
    machine,
    machine_history: history,
    lines: lines.map(({ _amount, ...line }) => line),
    hourly_rate: money(HOURLY_RATE),
    hours: money(hours),
    labor_amount: money(labor),
    parts_amount: money(partsAmount),
    total_amount: money(labor + partsAmount),
  };
}

function partJson(part: Part) {
  const { numbers, unit_price, ...rest } = part;
  return {
    ...rest,
    unit_price: money(unit_price),
    aliases: numbers.filter((n) => n.kind === "alias" && !n.retired_at).map((n) => n.number),
    retired_numbers: numbers
      .filter((n) => n.retired_at)
      .map((n) => ({ number: n.number, retired_at: n.retired_at })),
  };
}

function numberInUse(state: DemoState, value: string, exceptPart?: string) {
  const normalized = normalize(value);
  return state.parts.some(
    (p) => p.id !== exceptPart && p.numbers.some((n) => !n.retired_at && n.normalized_number === normalized),
  );
}

function partsRoute(
  state: DemoState,
  user: User,
  method: string,
  rest: string[],
  body: Record<string, unknown>,
  at: string,
  findPart: (id: unknown) => Part,
): Result {
  const [id, sub, numberId, subAction] = rest;
  if (!id) {
    if (method === "GET") {
      require(user, "view");
      return { body: state.parts.map(partJson) };
    }
    if (method === "POST") {
      require(user, "manage");
      const article = str(body.article_number);
      const name = str(body.name);
      if (!article || !name) throw new HttpError(422, [{ msg: "Artikelnummer och namn krävs." }]);
      if (numberInUse(state, article)) throw conflict("Article number already exists");
      const partId = newId();
      const part: Part = {
        id: partId,
        article_number: article,
        name,
        description: str(body.description),
        stock_quantity: Math.max(0, Number(body.initial_stock) || 0),
        unit_price: Math.max(0, Number(body.unit_price) || 0),
        location: str(body.location)?.toUpperCase() ?? null,
        needs_count: false,
        created_at: at,
        numbers: [{
          id: newId(), part_id: partId, number: article, normalized_number: normalize(article), kind: "primary",
          note: null, created_by: user.id, created_at: at, retired_at: null, retired_by: null,
        }],
      };
      state.parts.push(part);
      return { status: 201, body: partJson(part), changed: true };
    }
  }

  const part = findPart(id);
  if (!sub && method === "PATCH") {
    require(user, "manage");
    if (str(body.name)) part.name = str(body.name)!;
    if ("description" in body) part.description = str(body.description);
    if (body.unit_price !== undefined && body.unit_price !== null) part.unit_price = Math.max(0, Number(body.unit_price) || 0);
    if ("location" in body) part.location = str(body.location)?.toUpperCase() ?? null;
    return { body: partJson(part), changed: true };
  }
  if (sub === "numbers" && !numberId && method === "GET") {
    require(user, "view");
    return { body: part.numbers };
  }
  if (sub === "aliases" && method === "POST") {
    require(user, "manage");
    const value = str(body.number);
    if (!value) throw new HttpError(422, [{ msg: "Ange ett nummer." }]);
    if (numberInUse(state, value)) throw conflict("Article number already exists");
    part.numbers.push({
      id: newId(), part_id: part.id, number: value, normalized_number: normalize(value), kind: "alias",
      note: str(body.note), created_by: user.id, created_at: at, retired_at: null, retired_by: null,
    });
    return { status: 201, body: partJson(part), changed: true };
  }
  if (sub === "numbers" && numberId && subAction === "retire" && method === "POST") {
    require(user, "manage");
    const number = part.numbers.find((n) => n.id === numberId);
    if (!number) throw notFound("Part number");
    if (number.kind === "primary") throw conflict("The primary number cannot be retired. Change the primary number instead.");
    if (number.retired_at) throw conflict("Part number is already retired");
    number.retired_at = at;
    number.retired_by = user.id;
    return { body: partJson(part), changed: true };
  }
  if (sub === "primary-number" && method === "POST") {
    require(user, "manage");
    const value = str(body.number);
    if (!value) throw new HttpError(422, [{ msg: "Ange ett nummer." }]);
    const current = part.numbers.find((n) => n.kind === "primary" && !n.retired_at);
    if (current && current.normalized_number === normalize(value)) {
      throw conflict("The new primary number is the same as the current one");
    }
    const ownAlias = part.numbers.find((n) => !n.retired_at && n.kind === "alias" && n.normalized_number === normalize(value));
    if (!ownAlias && numberInUse(state, value)) throw conflict("Article number already exists");
    if (current) {
      current.retired_at = at;
      current.retired_by = user.id;
      if (body.keep_old_as_alias) {
        part.numbers.push({
          ...current, id: newId(), kind: "alias", note: "Tidigare primärnummer", created_at: at,
          created_by: user.id, retired_at: null, retired_by: null,
        });
      }
    }
    if (ownAlias) {
      ownAlias.retired_at = at;
      ownAlias.retired_by = user.id;
    }
    part.numbers.push({
      id: newId(), part_id: part.id, number: value, normalized_number: normalize(value), kind: "primary",
      note: str(body.note), created_by: user.id, created_at: at, retired_at: null, retired_by: null,
    });
    part.article_number = value;
    return { body: partJson(part), changed: true };
  }
  throw new HttpError(405, "Method Not Allowed");
}
