// Documents by e-mail (backend/app/workshop/emailing.py). The demo has no
// mail server: like the backend without one, every mail is only "written
// to the log" (mode "log", the app's Testläge) and kept in the audit log.

import { can, type Permission } from "../shared/roles.ts";
import { Fail, record, type Actor, type Body, type State } from "./core.ts";
import { getOrder } from "./orders.ts";
import { invoiceBasisPdf, jobSheet, serviceReport } from "./reports.ts";

const MODE = "log";

const DOCUMENTS: Record<string, { make: (state: State, id: string) => unknown; needs: Permission[] }> = {
  service_report: { make: serviceReport, needs: ["work_on_jobs", "manage_work_orders"] },
  invoice_basis: { make: invoiceBasisPdf, needs: ["invoice"] },
  job_sheet: { make: jobSheet, needs: ["manage_work_orders"] },
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function emailStatus() {
  return { enabled: true, mode: MODE };
}

export function emailDocument(state: State, actor: Actor, orderId: string, body: Body) {
  const document = String(body.document ?? "");
  const kind = DOCUMENTS[document];
  if (!kind) {
    throw new Fail(422, [{ loc: ["body", "document"], msg: "Input should be 'service_report', 'invoice_basis' or 'job_sheet'", type: "literal_error" }]);
  }
  const to = body.to;
  if (!Array.isArray(to) || to.length < 1 || to.length > 10) {
    throw new Fail(422, [{ loc: ["body", "to"], msg: "List should have between 1 and 10 items", type: "too_short" }]);
  }
  to.forEach((address, index) => {
    if (typeof address !== "string" || !EMAIL.test(address.trim())) {
      throw new Fail(422, [{ loc: ["body", "to", index], msg: "value is not a valid email address", type: "value_error" }]);
    }
  });
  if (body.message !== undefined && body.message !== null && (typeof body.message !== "string" || body.message.length > 2000)) {
    throw new Fail(422, [{ loc: ["body", "message"], msg: "String should have at most 2000 characters", type: "string_too_long" }]);
  }
  if (!kind.needs.some((permission) => can(actor.role, permission))) throw new Fail(403, "Not allowed to send this document");
  const order = getOrder(state, orderId);
  // Made as the backend makes it, so a document that cannot be made fails here too.
  kind.make(state, order.id);
  const recipients = [...new Set((to as string[]).map((address) => address.trim().toLowerCase()))];
  record(state, "work_order.emailed", actor.id, "work_order", order.id, { order_number: order.order_number, document, to: recipients });
  return { sent_to: recipients, mode: MODE };
}

export function emailDaySheets(state: State, actor: Actor, body: Body) {
  const day = String(body.day ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Fail(422, [{ loc: ["body", "day"], msg: "Input should be a valid date", type: "date_from_datetime_parsing" }]);
  const orders = state.workOrders
    .filter((order) => order.planned_date === day && ["open", "in_progress", "paused"].includes(order.status))
    .sort((a, b) => a.order_number.localeCompare(b.order_number));
  const byPerson = new Map<string, typeof orders>();
  let unassigned = 0;
  for (const order of orders) {
    if (!order.assigned_to) unassigned += 1;
    else byPerson.set(order.assigned_to, [...(byPerson.get(order.assigned_to) ?? []), order]);
  }
  const sent = [];
  for (const [personId, jobs] of byPerson) {
    const address = state.users.find((user) => user.id === personId)?.email;
    if (!address) continue;
    for (const job of jobs) {
      jobSheet(state, job.id);
      record(state, "work_order.emailed", actor.id, "work_order", job.id, { order_number: job.order_number, document: "job_sheet", to: [address] });
    }
    sent.push({ user_id: personId, email: address, orders: jobs.map((job) => job.order_number) });
  }
  return { sent, unassigned };
}
