// The in-browser API: the same addresses, permissions and answers as the
// backend's routers, over the demo's data.
//
// Every request is answered from a copy of the data. A change that fails
// leaves the data as it was, as a rolled-back transaction does; a change
// that succeeds hands back the new data for install.ts to keep. Writes
// with an Idempotency-Key are made at most once per user and key
// (backend/app/core/idempotency.py).

import { ask, briefing, briefingSummary, cancel, execute, status as assistantStatus } from "./assistant.ts";
import { billingCheck, companyDetailsResponse, setCompanyLogo, updateCompany, updateCompanyDetails } from "./company.ts";
import { emailDaySheets, emailDocument, emailStatus } from "./email.ts";
import { ENTITIES as SETUP_ENTITIES, describe as describeSetupFile, fieldNames as setupFieldNames, run as runSetupImport } from "./setup.ts";
import { countFeedback, feedbackImage, listFeedback, myFeedback, sendFeedback, updateFeedback } from "./feedback.ts";
import { can, type Permission } from "../shared/roles.ts";
import {
  auditLog,
  changeOwnPassword,
  changeRole,
  changeStatus,
  createUser,
  listUsers,
  login,
  refresh,
  resetPassword,
  userFromToken,
  userResponse,
} from "./admin.ts";
import { Fail, newId, nowIso, setRequestId, type Actor, type Body, type State, type User } from "./core.ts";
import {
  addEntries,
  addUnknown,
  approveCount,
  cancelCount,
  countDetail,
  createCount,
  createReconciliation,
  listCounts,
  listReconciliations,
  recount,
  resolveUnknown,
  reviewReconciliation,
  submitCount,
  updateLine,
} from "./counts.ts";
import type { FileAnswer } from "./files.ts";
import {
  exportEntity,
  getRun,
  getSettings,
  importFile,
  importStock,
  profiles,
  stockComparison,
  listRuns,
  pendingInvoices,
  repeatExport,
  runDetail,
  runFile,
  saveSettings,
} from "./integration.ts";
import {
  addCharge,
  addPhoto,
  adjustCharge,
  completeOrder,
  createCustomer,
  createMachine,
  createOrder,
  history,
  listCustomers,
  listMachines,
  listOrders,
  markInvoiced,
  orderDetail,
  pauseOrder,
  photoData,
  pricesResponse,
  removeCharge,
  removePhoto,
  reopenOrder,
  setCustomerArchived,
  setMachineArchived,
  setPartPrice,
  startOrder,
  technicians,
  updateCustomer,
  updateMachine,
  updateOrder,
  updatePrices,
  workshopUsers,
} from "./orders.ts";
import {
  addAlias,
  addBarcode,
  changePrimaryNumber,
  changeTracking,
  createPart,
  listParts,
  partNumbers,
  removeBarcode,
  removeImage,
  retireAlias,
  setImage,
  updatePart,
} from "./parts.ts";
import { locationLabels, partLabels } from "./labels.ts";
import {
  changeOrder as changePurchaseOrder,
  createOrder as createPurchaseOrder,
  createSupplier,
  listOrders as listPurchaseOrders,
  listSuppliers,
  orderDetail as purchaseOrderDetail,
  suggestions,
  updateOrder as updatePurchaseOrder,
  updateSupplier,
} from "./purchasing.ts";
import { levels, pickList, plannedParts, replacePlannedParts, setLevel } from "./refill.ts";
import { countFile, invoiceBasisPdf, jobSheet, movementsFile, serviceReport, slowMoversFile, stockValueFile } from "./reports.ts";
import {
  archiveLocation,
  createLocation,
  createReceipt,
  createReturn,
  createTransfer,
  createWithdrawal,
  getPart as getPartRecord,
  listBalances,
  listLocations,
  listMovements,
  makeDefault,
  newestFirst,
  partLots,
  receiptResponse,
  searchLots,
  traceLot,
  transferResponse,
  updateLocation,
  updateLot,
  withdrawalResponse,
} from "./stock.ts";

// -------------------------
// Requests and answers
// -------------------------

/** A file sent in a form; an image comes already scaled down (install.ts). */
export type Upload = {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
  picture: { dataUrl: string; width: number; height: number; png?: string } | null;
};

export type DemoRequest = {
  method: string;
  // The path after the API address, with its query.
  url: string;
  token: string | null;
  idempotencyKey: string | null;
  // A JSON body as sent, or "" for none.
  text: string;
  // A multipart body's fields.
  form: Record<string, string | Upload> | null;
};

export type DemoAnswer = {
  status: number;
  json?: unknown;
  file?: FileAnswer & { inline?: boolean };
  headers?: Record<string, string>;
};

/** The refresh cookie: who is signed in in this browser. */
export type Cookie = { get(): string | null; set(userId: string | null): void };

type Context = {
  state: State;
  user: User;
  actor: Actor;
  body: Body;
  query: URLSearchParams;
  form: Record<string, string | Upload> | null;
  key: string | null;
  params: string[];
  can(permission: Permission): boolean;
};

type Result = unknown | DemoAnswer;
type Handler = (context: Context) => Result | Promise<Result>;

// The workshop dependencies (backend/app/workshop/dependencies.py).
const viewer: Permission[] = ["view_data"];
const jobWorker: Permission[] = ["work_on_jobs"];
const jobEditor: Permission[] = ["work_on_jobs", "manage_work_orders"];
const manager: Permission[] = ["manage_work_orders"];
const invoicer: Permission[] = ["invoice"];
const registryManager: Permission[] = ["manage_registry"];
const partsManager: Permission[] = ["manage_parts"];
const goodsReceiver: Permission[] = ["receive_goods"];
const stockMover: Permission[] = ["move_stock"];
const stockCounter: Permission[] = ["count_stock"];
const countApprover: Permission[] = ["approve_counts"];
const integrator: Permission[] = ["manage_integrations"];
const purchaser: Permission[] = ["manage_parts", "receive_goods"];
const auditReader: Permission[] = ["view_audit_log"];
const feedbackManager: Permission[] = ["manage_feedback"];
// Signed in, whatever the role.
const anyone: Permission[] = [];

type Route = { method: string; pattern: RegExp; names: string[]; permissions: Permission[]; handle: Handler; ownKey?: boolean };

const ID = "([^/]+)";
const routes: Route[] = [];
function route(method: string, path: string, permissions: Permission[], handle: Handler, ownKey = false) {
  const pattern = new RegExp(`^${path.replace(/\{[a-z_]+\}/g, ID).replace(/\./g, "\\.")}$`);
  const names = [...path.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1] ?? "");
  routes.push({ method, pattern, names, permissions, handle, ownKey });
}

const created = (json: unknown): DemoAnswer => ({ status: 201, json });
const noContent: DemoAnswer = { status: 204 };
const fileAnswer = (file: FileAnswer, inline = false): DemoAnswer => ({ status: 200, file: { ...file, inline } });

function param(context: Context, index: number): string {
  return context.params[index] ?? "";
}

function upload(context: Context, field = "file"): Upload {
  const value = context.form?.[field];
  if (!value || typeof value === "string") {
    throw new Fail(422, [{ loc: ["body", field], msg: "Field required", type: "missing" }]);
  }
  return value;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function picture(context: Context) {
  const file = upload(context);
  // part_images.py: the backend reads the image itself; here the browser
  // has decoded it (install.ts), so a file it cannot read is not an image.
  if (file.size > MAX_IMAGE_BYTES) throw new Fail(413, "The image is larger than 15 MB");
  if (!IMAGE_TYPES.includes(file.type) || !file.picture) throw new Fail(422, "The file is not a JPEG, PNG or WebP image");
  return file.picture;
}

function formBody(context: Context): Body {
  const body: Body = {};
  for (const [field, value] of Object.entries(context.form ?? {})) {
    if (typeof value === "string") body[field] = value;
  }
  return body;
}

function dataUrlFile(dataUrl: string, name: string): FileAnswer {
  const [head = "", data = ""] = dataUrl.split(",", 2);
  const mediaType = /^data:([^;,]+)/.exec(head)?.[1] ?? "application/octet-stream";
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { bytes, mediaType, name };
}

// --- Users and the audit log ---
route("GET", "/auth/me", anyone, (c) => userResponse(c.user));
route("POST", "/auth/password", anyone, (c) => changeOwnPassword(c.state, c.user, c.body));
route("GET", "/users", anyone, (c) => listUsers(c.state, c.user));
route("POST", "/users", anyone, (c) => createUser(c.state, c.user, c.body));
route("PATCH", "/users/{user_id}/role", anyone, (c) => changeRole(c.state, c.user, param(c, 0), c.body));
route("PATCH", "/users/{user_id}/status", anyone, (c) => changeStatus(c.state, c.user, param(c, 0), c.body));
route("POST", "/users/{user_id}/password", anyone, (c) => {
  resetPassword(c.state, c.user, param(c, 0), c.body);
  return noContent;
});
route("GET", "/audit-log", auditReader, (c) => auditLog(c.state, c.query));

// --- Work orders ---
const W = "/workshop/work-orders";
route("POST", W, manager, (c) => created(createOrder(c.state, c.body)));
route("GET", W, viewer, (c) => listOrders(c.state));
route("GET", `${W}/{work_order_id}`, viewer, (c) => orderDetail(c.state, param(c, 0)));
route("GET", `${W}/{work_order_id}/service-report.pdf`, viewer, (c) => fileAnswer(serviceReport(c.state, param(c, 0))));
route("GET", `${W}/{work_order_id}/job-sheet.pdf`, viewer, (c) => fileAnswer(jobSheet(c.state, param(c, 0))));
route("POST", `${W}/email-day-sheets`, manager, (c) => emailDaySheets(c.state, c.actor, c.body));
route("POST", `${W}/{work_order_id}/email`, jobEditor, (c) => emailDocument(c.state, c.actor, param(c, 0), c.body));
route("GET", `${W}/{work_order_id}/billing-check`, invoicer, (c) => billingCheck(c.state, param(c, 0)));
route("GET", `${W}/{work_order_id}/invoice-basis.pdf`, viewer, (c) => fileAnswer(invoiceBasisPdf(c.state, param(c, 0))));
route("PATCH", `${W}/{work_order_id}`, viewer, (c) => updateOrder(c.state, c.actor, param(c, 0), c.body));
route("POST", `${W}/{work_order_id}/start`, jobWorker, (c) => startOrder(c.state, c.actor, param(c, 0), c.body));
route("POST", `${W}/{work_order_id}/pause`, jobWorker, (c) => pauseOrder(c.state, c.actor, param(c, 0), c.body));
route("POST", `${W}/{work_order_id}/complete`, jobWorker, (c) => completeOrder(c.state, c.actor, param(c, 0), c.body));
route("POST", `${W}/{work_order_id}/reopen`, manager, (c) => reopenOrder(c.state, c.actor, param(c, 0)));
route("POST", `${W}/{work_order_id}/invoiced`, invoicer, (c) => markInvoiced(c.state, c.actor, param(c, 0)));
route("POST", `${W}/{work_order_id}/charges`, jobEditor, (c) => created(addCharge(c.state, c.actor, param(c, 0), c.body)));
route("DELETE", `${W}/{work_order_id}/charges/{charge_id}`, jobEditor, (c) => {
  removeCharge(c.state, c.actor, param(c, 0), param(c, 1));
  return noContent;
});
route("PATCH", `${W}/{work_order_id}/charges/{charge_id}`, manager, (c) => adjustCharge(c.state, c.actor, param(c, 0), param(c, 1), c.body));
route("PUT", `${W}/{work_order_id}/parts/{part_id}/price`, manager, (c) => setPartPrice(c.state, c.actor, param(c, 0), param(c, 1), c.body));
route("POST", `${W}/{work_order_id}/photos`, jobEditor, (c) => created(addPhoto(c.state, c.actor, param(c, 0), formBody(c), picture(c))));
route("GET", `${W}/{work_order_id}/photos/{photo_id}`, viewer, (c) =>
  fileAnswer(dataUrlFile(photoData(c.state, param(c, 0), param(c, 1)), `${param(c, 1)}.webp`), true),
);
route("DELETE", `${W}/{work_order_id}/photos/{photo_id}`, jobEditor, (c) => {
  removePhoto(c.state, c.actor, param(c, 0), param(c, 1));
  return noContent;
});

// --- The business assistant (backend/app/services/assistant) ---
const assistantUser: Permission[] = ["use_ai"];
route("GET", "/assistant/status", assistantUser, () => assistantStatus());
route("GET", "/assistant/briefing", assistantUser, (c) => briefing(c.state, c.actor));
route("GET", "/assistant/briefing/summary", assistantUser, () => briefingSummary());
route("POST", "/assistant/ask", assistantUser, (c) => ask(c.state, c.actor, c.body));
route("POST", "/assistant/proposals/{proposal_id}/execute", assistantUser, (c) => execute(c.state, c.actor, param(c, 0)));
route("POST", "/assistant/proposals/{proposal_id}/cancel", assistantUser, (c) => cancel(c.state, c.actor, param(c, 0)));

// --- Feedback for the developer (backend/app/feedback) ---
route("POST", "/feedback", anyone, (c) => {
  const file = c.form?.file;
  const image = file && typeof file !== "string" ? picture(c) : null;
  return created(sendFeedback(c.state, c.user, formBody(c), image));
});
route("GET", "/feedback/mine", anyone, (c) => myFeedback(c.state, c.user));
route("GET", "/feedback", feedbackManager, (c) => listFeedback(c.state, c.query));
route("GET", "/feedback/count", feedbackManager, (c) => countFeedback(c.state));
route("GET", "/feedback/{feedback_id}/image", anyone, (c) =>
  fileAnswer(dataUrlFile(feedbackImage(c.state, c.user, param(c, 0), c.can("manage_feedback")), `${param(c, 0)}.webp`), true),
);
route("PATCH", "/feedback/{feedback_id}", feedbackManager, (c) => updateFeedback(c.state, c.user, param(c, 0), c.body));

// --- Customers, machines, prices, people ---
const S = "/workshop";
route("GET", `${S}/customers`, viewer, (c) => listCustomers(c.state));
route("POST", `${S}/customers`, registryManager, (c) => created(createCustomer(c.state, c.body)));
route("PATCH", `${S}/customers/{customer_id}`, registryManager, (c) => updateCustomer(c.state, c.user.id, param(c, 0), c.body));
route("POST", `${S}/customers/{customer_id}/archive`, registryManager, (c) => setCustomerArchived(c.state, c.user.id, param(c, 0), true));
route("POST", `${S}/customers/{customer_id}/restore`, registryManager, (c) => setCustomerArchived(c.state, c.user.id, param(c, 0), false));
route("GET", `${S}/machines`, viewer, (c) => listMachines(c.state));
route("POST", `${S}/machines`, registryManager, (c) => created(createMachine(c.state, c.body)));
route("PATCH", `${S}/machines/{machine_id}`, registryManager, (c) => updateMachine(c.state, c.user.id, param(c, 0), c.body));
route("POST", `${S}/machines/{machine_id}/archive`, registryManager, (c) => setMachineArchived(c.state, c.user.id, param(c, 0), true));
route("POST", `${S}/machines/{machine_id}/restore`, registryManager, (c) => setMachineArchived(c.state, c.user.id, param(c, 0), false));
route("GET", `${S}/machines/{machine_id}/history`, viewer, (c) => history(c.state, param(c, 0)));
route("GET", `${S}/prices`, viewer, (c) => pricesResponse(c.state));
route("PUT", `${S}/prices`, invoicer, (c) => updatePrices(c.state, c.user.id, c.body));
route("GET", `${S}/company-details`, viewer, (c) => companyDetailsResponse(c.state));
route("PUT", `${S}/company-details`, invoicer, (c) => {
  updateCompanyDetails(c.state, c.user.id, c.body);
  return companyDetailsResponse(c.state);
});
route("PUT", `${S}/company`, invoicer, (c) => updateCompany(c.state, c.user.id, c.body));
route("PUT", `${S}/company-logo`, invoicer, (c) => setCompanyLogo(c.state, c.user.id, picture(c)));
route("DELETE", `${S}/company-logo`, invoicer, (c) => setCompanyLogo(c.state, c.user.id, null));
route("GET", `${S}/company-logo`, viewer, (c) => {
  const logo = c.state.companyLogo;
  if (!logo) throw new Fail(404, "The company has no logo");
  const file = dataUrlFile(logo.image, "logga");
  return fileAnswer({ ...file, name: file.mediaType === "image/png" ? "logga.png" : "logga.jpg" }, true);
});
route("GET", `${S}/email-status`, viewer, () => emailStatus());

// --- Lägg upp lagret (routers/setup_import.py) ---
const SETUP_NEEDS: Record<string, Permission> = { parts: "manage_parts", customers: "manage_registry", machines: "manage_registry" };
const setupAllowed = (c: Context) => SETUP_ENTITIES.filter((entity) => c.can(SETUP_NEEDS[entity] as Permission));
function setupRun(c: Context, save: boolean) {
  const entity = String(c.form?.entity ?? "");
  if (!(SETUP_ENTITIES as readonly string[]).includes(entity)) {
    throw new Fail(422, [{ loc: ["body", "entity"], msg: "Input should be 'parts', 'customers' or 'machines'", type: "literal_error" }]);
  }
  if (!setupAllowed(c).includes(entity as (typeof SETUP_ENTITIES)[number])) throw new Fail(403, "Insufficient permissions");
  let mapping: unknown;
  try {
    mapping = JSON.parse(String(c.form?.mapping ?? ""));
  } catch {
    throw new Fail(422, "The column choice is not valid JSON");
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) ||
      !Object.values(mapping).every((item) => item === null || typeof item === "string")) {
    throw new Fail(422, "The column choice must map each field to a column name");
  }
  const file = upload(c);
  return runSetupImport(c.state, c.user.id, entity, file.bytes, mapping as Record<string, string | null>, save, file.name);
}
const setupUser: Permission[] = ["manage_parts", "manage_registry"];
route("GET", `${S}/setup-import/fields`, setupUser, (c) => ({ fields: setupFieldNames(), allowed: setupAllowed(c) }));
route("POST", `${S}/setup-import/read`, setupUser, (c) => describeSetupFile(upload(c).bytes, setupAllowed(c)));
route("POST", `${S}/setup-import/check`, setupUser, (c) => setupRun(c, false));
route("POST", `${S}/setup-import/save`, setupUser, (c) => setupRun(c, true));
route("GET", `${S}/technicians`, viewer, (c) => technicians(c.state));
route("GET", `${S}/users`, viewer, (c) => workshopUsers(c.state));

// --- Parts ---
const P = "/workshop/parts";
route("POST", P, partsManager, (c) => created(createPart(c.state, c.user.id, c.body)));
route("GET", P, viewer, (c) => listParts(c.state));
route("PATCH", `${P}/{part_id}`, partsManager, (c) => updatePart(c.state, c.user.id, param(c, 0), c.body));
route("POST", `${P}/{part_id}/tracking`, partsManager, (c) => changeTracking(c.state, c.user.id, param(c, 0), c.body));
route("POST", `${P}/{part_id}/barcodes`, partsManager, (c) => created(addBarcode(c.state, c.user.id, param(c, 0), c.body)));
route("DELETE", `${P}/{part_id}/barcodes/{barcode_id}`, partsManager, (c) => {
  removeBarcode(c.state, param(c, 0), param(c, 1));
  return noContent;
});
route("PUT", `${P}/{part_id}/image`, partsManager, (c) => setImage(c.state, param(c, 0), picture(c).dataUrl));
route("DELETE", `${P}/{part_id}/image`, partsManager, (c) => removeImage(c.state, param(c, 0)));
route("GET", `${P}/{part_id}/image`, viewer, (c) => {
  const part = getPartRecord(c.state, param(c, 0));
  if (!part.image) throw new Fail(404, "The part has no image");
  return fileAnswer(dataUrlFile(part.image, part.image_file ?? "bild.webp"), true);
});
route("GET", `${P}/{part_id}/numbers`, viewer, (c) => partNumbers(c.state, param(c, 0)));
route("POST", `${P}/{part_id}/aliases`, partsManager, (c) => created(addAlias(c.state, c.user.id, param(c, 0), c.body)));
route("POST", `${P}/{part_id}/numbers/{number_id}/retire`, partsManager, (c) => retireAlias(c.state, c.user.id, param(c, 0), param(c, 1)));
route("POST", `${P}/{part_id}/primary-number`, partsManager, (c) => changePrimaryNumber(c.state, c.user.id, param(c, 0), c.body));

// --- Lots, locations, balances ---
route("GET", `${P}/{part_id}/lots`, viewer, (c) => partLots(c.state, param(c, 0), c.query.get("include_empty") === "true"));
route("GET", `${S}/stock-lots`, viewer, (c) => searchLots(c.state, c.query));
route("GET", `${S}/stock-lots/{lot_id}/trace`, viewer, (c) => traceLot(c.state, param(c, 0)));
route("PATCH", `${S}/stock-lots/{lot_id}`, partsManager, (c) => updateLot(c.state, c.user.id, param(c, 0), c.body));
route("GET", `${S}/locations`, viewer, (c) => listLocations(c.state));
route("POST", `${S}/locations`, partsManager, (c) => created(createLocation(c.state, c.user.id, c.body)));
route("PATCH", `${S}/locations/{location_id}`, partsManager, (c) => updateLocation(c.state, param(c, 0), c.body));
route("POST", `${S}/locations/{location_id}/default`, partsManager, (c) => makeDefault(c.state, param(c, 0)));
route("POST", `${S}/locations/{location_id}/archive`, partsManager, (c) => archiveLocation(c.state, c.user.id, param(c, 0)));
route("GET", `${S}/stock-balances`, viewer, (c) => listBalances(c.state, c.query));

// --- Stock documents ---
route("POST", `${S}/withdrawals`, jobWorker, (c) => created(createWithdrawal(c.state, c.user.id, c.body)));
route("GET", `${S}/withdrawals`, viewer, (c) => newestFirst(c.state.withdrawals).map((item) => withdrawalResponse(c.state, item)));
route("POST", `${S}/receipts`, goodsReceiver, (c) => {
  const { status, body } = createReceipt(c.state, c.user.id, ownKey(c), c.body);
  return { status, json: body };
}, true);
route("GET", `${S}/receipts`, viewer, (c) => newestFirst(c.state.receipts).map((item) => receiptResponse(c.state, item)));
route("POST", `${S}/returns`, jobWorker, (c) => created(createReturn(c.state, c.user.id, c.body)));
route("POST", `${S}/transfers`, stockMover, (c) => {
  const { status, body } = createTransfer(c.state, c.user.id, ownKey(c), c.body);
  return { status, json: body };
}, true);
route("GET", `${S}/transfers`, viewer, (c) => {
  const limit = limitParam(c.query, 100, 500);
  return newestFirst(c.state.transfers).slice(0, limit).map((item) => transferResponse(c.state, item));
});
route("GET", `${S}/stock-movements`, viewer, (c) => listMovements(c.state, c.query));
route("GET", `${S}/reports/stock-value.{format}`, viewer, (c) => fileAnswer(stockValueFile(c.state, param(c, 0))));
route("GET", `${S}/reports/movements.{format}`, viewer, (c) => fileAnswer(movementsFile(c.state, c.query, reportFormat(c))));
route("GET", `${S}/reports/slow-movers.{format}`, viewer, (c) => fileAnswer(slowMoversFile(c.state, c.query, reportFormat(c))));
route("GET", `${S}/reports/labels/parts.pdf`, viewer, (c) => fileAnswer(partLabels(c.state, c.query)));
route("GET", `${S}/reports/labels/locations.pdf`, viewer, (c) => fileAnswer(locationLabels(c.state, c.query)));

// --- Purchasing ---
route("GET", `${S}/suppliers`, viewer, (c) => listSuppliers(c.state, c.query));
route("POST", `${S}/suppliers`, purchaser, (c) => created(createSupplier(c.state, c.body)));
route("PATCH", `${S}/suppliers/{supplier_id}`, purchaser, (c) => updateSupplier(c.state, param(c, 0), c.body));
route("GET", `${S}/purchase-suggestions`, viewer, (c) => suggestions(c.state));
route("GET", `${S}/purchase-orders`, viewer, (c) => listPurchaseOrders(c.state, c.query));
route("GET", `${S}/purchase-orders/{order_id}`, viewer, (c) => purchaseOrderDetail(c.state, param(c, 0)));
route("POST", `${S}/purchase-orders`, purchaser, (c) => created(createPurchaseOrder(c.state, c.user.id, c.body)));
route("PATCH", `${S}/purchase-orders/{order_id}`, purchaser, (c) => updatePurchaseOrder(c.state, param(c, 0), c.body));
route("POST", `${S}/purchase-orders/{order_id}/{action}`, purchaser, (c) => changePurchaseOrder(c.state, c.user.id, param(c, 0), param(c, 1)));

// --- Van levels, planned parts, pick list ---
route("GET", `${S}/locations/{location_id}/levels`, viewer, (c) => levels(c.state, param(c, 0)));
route("PUT", `${S}/locations/{location_id}/levels/{part_id}`, partsManager, (c) => setLevel(c.state, param(c, 0), param(c, 1), c.body));
route("GET", `${W}/{work_order_id}/planned-parts`, viewer, (c) => plannedParts(c.state, param(c, 0)));
route("PUT", `${W}/{work_order_id}/planned-parts`, manager, (c) => replacePlannedParts(c.state, param(c, 0), c.body));
route("GET", `${S}/pick-list`, viewer, (c) => pickList(c.state, c.query));

// --- Reconciliations and stock counts ---
route("POST", `${S}/reconciliations`, stockCounter, (c) => created(createReconciliation(c.state, c.user.id, c.body)));
route("GET", `${S}/reconciliations`, viewer, (c) => listReconciliations(c.state));
route("POST", `${S}/reconciliations/{reconciliation_id}/review`, countApprover, (c) => reviewReconciliation(c.state, c.user.id, param(c, 0), c.body));
const C = "/workshop/stock-counts";
const approves = (c: Context) => c.can("approve_counts");
const detail = (c: Context, id: string) => countDetail(c.state, id, c.user.id, approves(c));
route("GET", C, viewer, (c) => listCounts(c.state, c.query));
route("GET", `${C}/{count_id}/report.{format}`, viewer, (c) => fileAnswer(countFile(c.state, param(c, 0), c.user.id, approves(c), param(c, 1))));
route("POST", C, stockCounter, (c) => created(detail(c, createCount(c.state, c.user.id, c.body).id)));
route("GET", `${C}/{count_id}`, viewer, (c) => detail(c, param(c, 0)));
route("POST", `${C}/{count_id}/entries`, stockCounter, (c) => addEntries(c.state, c.user.id, param(c, 0), c.body, approves(c)));
route("PATCH", `${C}/{count_id}/lines/{line_id}`, stockCounter, (c) => updateLine(c.state, param(c, 0), param(c, 1), c.body, approves(c)));
route("POST", `${C}/{count_id}/unknowns`, stockCounter, (c) => created(addUnknown(c.state, c.user.id, param(c, 0), c.body)));
route("POST", `${C}/{count_id}/unknowns/{unknown_id}/resolve`, stockCounter, (c) =>
  resolveUnknown(c.state, c.user.id, param(c, 0), param(c, 1), c.body),
);
route("POST", `${C}/{count_id}/submit`, stockCounter, (c) => {
  submitCount(c.state, c.user.id, param(c, 0));
  return detail(c, param(c, 0));
});
route("POST", `${C}/{count_id}/recount`, countApprover, (c) => {
  recount(c.state, c.user.id, param(c, 0), c.body);
  return detail(c, param(c, 0));
});
route("POST", `${C}/{count_id}/approve`, countApprover, (c) => {
  approveCount(c.state, c.user.id, param(c, 0));
  return detail(c, param(c, 0));
});
route("POST", `${C}/{count_id}/cancel`, stockCounter, (c) => {
  cancelCount(c.state, c.user.id, param(c, 0), approves(c));
  return detail(c, param(c, 0));
});

// --- Pyramid ---
const I = "/workshop/integration";
route("GET", `${I}/settings`, integrator, (c) => getSettings(c.state));
route("PUT", `${I}/settings`, integrator, (c) => saveSettings(c.state, c.user.id, c.body));
route("GET", `${I}/profiles`, integrator, () => profiles());
route("POST", `${I}/import-stock`, integrator, async (c) => {
  const file = upload(c);
  return created(await importStock(c.state, c.user.id, { name: file.name, bytes: file.bytes }));
});
route("GET", `${I}/stock-comparison`, ["manage_parts", "manage_integrations"], (c) => stockComparison(c.state, can(c.user.role, "invoice")));
route("POST", `${I}/import/{entity}`, integrator, async (c) => {
  const file = upload(c);
  const dryRun = ["true", "1", "on", "yes"].includes(String(c.form?.dry_run ?? "false").toLowerCase());
  return created(await importFile(c.state, c.user.id, param(c, 0), { name: file.name, bytes: file.bytes }, dryRun));
});
route("POST", `${I}/export/{entity}`, integrator, async (c) => created(await exportEntity(c.state, c.user.id, param(c, 0))));
route("GET", `${I}/invoices/pending`, integrator, (c) => pendingInvoices(c.state));
route("GET", `${I}/runs`, integrator, (c) => listRuns(c.state, c.query));
route("GET", `${I}/runs/{run_id}`, integrator, (c) => runDetail(c.state, getRun(c.state, param(c, 0))));
route("GET", `${I}/runs/{run_id}/file`, integrator, (c) => fileAnswer(runFile(c.state, param(c, 0))));
route("POST", `${I}/runs/{run_id}/repeat`, integrator, async (c) => created(await repeatExport(c.state, c.user.id, param(c, 0))));

function reportFormat(context: Context): string {
  const format = param(context, 0);
  if (format !== "csv" && format !== "xlsx") throw new Fail(422, [{ loc: ["path", "file_format"], msg: "Input should be 'csv' or 'xlsx'", type: "literal_error" }]);
  return format;
}

function limitParam(query: URLSearchParams, fallback: number, max: number): number {
  const raw = query.get("limit");
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Fail(422, [{ loc: ["query", "limit"], msg: `Input should be between 1 and ${max}`, type: "value_error" }]);
  }
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_REUSED = "The Idempotency-Key was already used for a different request";
const KEY_NOT_UUID = "Idempotency-Key must be a UUID";
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];
// Kept answers per browser data: enough for any queue of changes.
const KEPT_ANSWERS = 300;

// The receipt and transfer endpoints read the key themselves and need one.
function ownKey(context: Context): string {
  const key = context.key;
  if (!key) {
    throw new Fail(422, [{ loc: ["header", "Idempotency-Key"], msg: "Field required", type: "missing" }]);
  }
  if (!UUID.test(key)) {
    throw new Fail(422, [{ loc: ["header", "Idempotency-Key"], msg: "Input should be a valid UUID", type: "uuid_parsing" }]);
  }
  return key.toLowerCase();
}

// Pydantic's message for a path id that is not a UUID.
function uuidProblem(value: string): string {
  const bad = [...value].findIndex((char) => !/[0-9a-fA-F-]/.test(char));
  if (bad >= 0) return `Input should be a valid UUID, invalid character: found \`${value[bad]}\` at ${bad}`;
  return `Input should be a valid UUID, invalid length: expected length 32 for simple format, found ${value.replace(/-/g, "").length}`;
}

function isAnswer(value: unknown): value is DemoAnswer {
  return typeof value === "object" && value !== null && "status" in value && typeof (value as DemoAnswer).status === "number" &&
    ("json" in value || "file" in value || (value as DemoAnswer).status === 204);
}

function failure(error: unknown): DemoAnswer {
  if (error instanceof Fail) return { status: error.status, json: { detail: error.detail } };
  // A mistake in the demo itself: shown as the backend shows its own.
  console.error(error);
  return { status: 500, json: { detail: "Internal Server Error" } };
}

function working(state: State): State {
  const { photoData: pictures, ...rest } = state;
  return { ...structuredClone(rest), photoData: { ...pictures } };
}

function keepAnswer(state: State, id: string, fingerprint: string, answer: DemoAnswer) {
  state.answers[id] = { fingerprint, status: answer.status, body: answer.json ?? null, saved_at: nowIso() };
  const ids = Object.keys(state.answers);
  if (ids.length > KEPT_ANSWERS) {
    ids
      .sort((a, b) => (state.answers[a]?.saved_at ?? "").localeCompare(state.answers[b]?.saved_at ?? ""))
      .slice(0, ids.length - KEPT_ANSWERS)
      .forEach((old) => delete state.answers[old]);
  }
}

/** Answers one request. `state` is never changed; a successful change
 * comes back as `next`. */
export async function handle(state: State, request: DemoRequest, cookie: Cookie): Promise<{ answer: DemoAnswer; next: State | null }> {
  const method = request.method.toUpperCase();
  const [path = "", search = ""] = request.url.split("?", 2);
  const query = new URLSearchParams(search);

  let body: Body = {};
  if (request.text) {
    try {
      const parsed: unknown = JSON.parse(request.text);
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Body) : {};
    } catch {
      return { answer: { status: 422, json: { detail: [{ loc: ["body", 0], msg: "JSON decode error", type: "json_invalid" }] } }, next: null };
    }
  }

  // Signing in and out need no token.
  if (path === "/auth/login" && method === "POST") {
    try {
      const { user, body: token } = login(state, body);
      cookie.set(user.id);
      return { answer: { status: 200, json: token }, next: null };
    } catch (error) {
      return { answer: failure(error), next: null };
    }
  }
  if (path === "/auth/refresh" && method === "POST") {
    try {
      return { answer: { status: 200, json: refresh(state, cookie.get()) }, next: null };
    } catch (error) {
      cookie.set(null);
      return { answer: failure(error), next: null };
    }
  }
  if (path === "/auth/logout" && method === "POST") {
    cookie.set(null);
    return { answer: { status: 204 }, next: null };
  }

  let found: { route: Route; params: string[] } | null = null;
  let pathKnown = false;
  for (const each of routes) {
    const match = each.pattern.exec(path);
    if (!match) continue;
    pathKnown = true;
    if (each.method === method) {
      found = { route: each, params: match.slice(1).map((value) => decodeURIComponent(value)) };
      break;
    }
  }
  if (!found) {
    return { answer: pathKnown ? { status: 405, json: { detail: "Method Not Allowed" } } : { status: 404, json: { detail: "Not Found" } }, next: null };
  }

  const next = working(state);
  setRequestId(newId().replace(/-/g, ""));
  try {
    const user = userFromToken(next, request.token);
    const write = WRITE_METHODS.includes(method);
    let kept: string | null = null;
    let fingerprint = "";
    if (write && request.idempotencyKey !== null && !found.route.ownKey) {
      if (!UUID.test(request.idempotencyKey)) throw new Fail(422, KEY_NOT_UUID);
      kept = `${user.id} ${request.idempotencyKey.toLowerCase()}`;
      fingerprint = `${method} ${path}?${search}\n${request.form ? "" : request.text}`;
      const earlier = next.answers[kept];
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw new Fail(409, KEY_REUSED);
        return {
          answer: { status: earlier.status, json: earlier.body ?? undefined, headers: { "Idempotent-Replayed": "true" } },
          next: null,
        };
      }
    }
    const permissions = found.route.permissions;
    if (permissions.length && !permissions.some((permission) => can(user.role, permission))) {
      throw new Fail(403, "Du saknar behörighet för denna åtgärd.");
    }
    found.route.names.forEach((name, index) => {
      const value = found?.params[index] ?? "";
      if (name.endsWith("_id") && !UUID.test(value)) throw new Fail(422, [{ loc: ["path", name], msg: uuidProblem(value), type: "uuid_parsing" }]);
    });
    const context: Context = {
      state: next,
      user,
      actor: { user, role: user.role, id: user.id },
      body,
      query,
      form: request.form,
      key: request.idempotencyKey,
      params: found.params,
      can: (permission) => can(user.role, permission),
    };
    const result = await found.route.handle(context);
    const answer: DemoAnswer = isAnswer(result) ? result : { status: 200, json: result };
    if (!write) return { answer, next: null };
    if (kept && answer.status < 400) keepAnswer(next, kept, fingerprint, answer);
    return { answer, next };
  } catch (error) {
    return { answer: failure(error), next: null };
  } finally {
    setRequestId(null);
  }
}
