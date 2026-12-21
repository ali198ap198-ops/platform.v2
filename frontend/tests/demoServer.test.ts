// The demo build's in-browser API (src/demo/). Its answers were compared
// with the real backend request by request; these tests keep the rules
// that matter most for trying the app: sign-in, permissions, a failed
// change leaving no trace, and a change sent twice made once.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { seedState } from "../src/demo/seed.ts";
import { handle, type DemoRequest } from "../src/demo/server.ts";
import type { State } from "../src/demo/core.ts";

function browser() {
  let state: State = seedState();
  let refresh: string | null = null;
  const cookie = { get: () => refresh, set: (value: string | null) => { refresh = value; } };
  async function send(request: Partial<DemoRequest> & { url: string }) {
    const { answer, next } = await handle(state, { method: "GET", token: null, idempotencyKey: null, text: "", form: null, ...request }, cookie);
    if (next) state = next;
    return answer;
  }
  async function login(email: string, password = "Demo1234!") {
    return send({ method: "POST", url: "/auth/login", text: JSON.stringify({ email, password }) });
  }
  return { send, login, state: () => state, refresh: () => refresh };
}

async function signedIn(email: string) {
  const b = browser();
  const token = ((await b.login(email)).json as { access_token: string }).access_token;
  return { ...b, token };
}

describe("demo API", () => {
  it("has the demo workshop", () => {
    const state = seedState();
    assert.deepEqual(state.users.map((user) => user.email).sort(), ["admin@demo.se", "kontor@demo.se", "lager@demo.se", "patrik@demo.se", "revisor@demo.se", "sara@demo.se", "verkmastare@agrohill.se"]);
    assert.deepEqual(state.workOrders.map((order) => order.order_number).sort(), ["1000", "1001", "1002", "1003", "1004", "1005", "1006"]);
    assert.equal(state.workOrders.find((order) => order.order_number === "1000")?.status, "invoiced");
    assert.equal(state.workOrders.find((order) => order.order_number === "1006")?.status, "completed");
    assert.equal(state.counts[0]?.status, "review");
  });

  it("signs in with the right password only, and keeps the session for a reload", async () => {
    const b = browser();
    assert.equal((await b.login("patrik@demo.se", "fel")).status, 401);
    assert.equal((await b.login("patrik@demo.se")).status, 200);
    const renewed = await b.send({ method: "POST", url: "/auth/refresh" });
    assert.equal(renewed.status, 200);
    await b.send({ method: "POST", url: "/auth/logout" });
    assert.equal((await b.send({ method: "POST", url: "/auth/refresh" })).status, 401);
  });

  it("refuses what the role may not do", async () => {
    const patrik = await signedIn("patrik@demo.se");
    const answer = await patrik.send({ method: "PUT", url: "/workshop/prices", token: patrik.token, text: JSON.stringify({ hourly_rate: 1, vat_percent: 25 }) });
    assert.equal(answer.status, 403);
    assert.equal((await patrik.send({ url: "/users", token: patrik.token })).status, 403);
  });

  it("leaves the data as it was when a change fails", async () => {
    const lager = await signedIn("lager@demo.se");
    const before = JSON.stringify(lager.state());
    const part = lager.state().parts[0];
    const answer = await lager.send({ method: "POST", url: "/workshop/receipts", token: lager.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ part_id: part?.id, quantity: 0 }) });
    assert.equal(answer.status, 422);
    assert.equal(JSON.stringify(lager.state()), before);
  });

  it("makes a change sent twice with the same key once", async () => {
    const patrik = await signedIn("patrik@demo.se");
    const order = patrik.state().workOrders.find((item) => item.order_number === "1001");
    const part = patrik.state().parts.find((item) => item.article_number === "40-0610");
    const request = {
      method: "POST", url: "/workshop/withdrawals", token: patrik.token, idempotencyKey: crypto.randomUUID(),
      text: JSON.stringify({ part_id: part?.id, work_order_id: order?.id, quantity: 1 }),
    };
    const first = await patrik.send(request);
    const second = await patrik.send(request);
    assert.equal(first.status, 201);
    assert.deepEqual(second.json, first.json);
    assert.equal(second.headers?.["Idempotent-Replayed"], "true");
    assert.equal(patrik.state().withdrawals.length, 4);
  });

  it("keeps the seller's details for customer PDFs and checks the invoice before billing", async () => {
    const office = await signedIn("kontor@demo.se");
    const empty = (await office.send({ url: "/workshop/company-details", token: office.token })).json as Record<string, unknown>;
    assert.equal(empty.org_number, null);
    const saved = await office.send({ method: "PUT", url: "/workshop/company-details", token: office.token, text: JSON.stringify({ legal_name: " Demoverkstad AB ", f_skatt: true }) });
    assert.equal(saved.status, 200);
    assert.equal((saved.json as Record<string, unknown>).legal_name, "Demoverkstad AB");
    assert.ok(office.state().audit.some((entry) => entry.action === "company_details.changed"));
    const patrik = await signedIn("patrik@demo.se");
    assert.equal((await patrik.send({ method: "PUT", url: "/workshop/company-details", token: patrik.token, text: "{}" })).status, 403);
    const order = office.state().workOrders.find((item) => item.order_number === "1006");
    const check = await office.send({ url: `/workshop/work-orders/${order?.id}/billing-check`, token: office.token });
    assert.equal(check.status, 200);
    assert.ok(Array.isArray((check.json as { warnings: unknown[] }).warnings));
    assert.equal((await patrik.send({ url: `/workshop/work-orders/${order?.id}/billing-check`, token: patrik.token })).status, 403);
  });

  it("keeps the customer's reference on the order and the invoice basis", async () => {
    const office = await signedIn("kontor@demo.se");
    const order = office.state().workOrders.find((item) => item.order_number === "1006");
    const url = `/workshop/work-orders/${order?.id}`;
    const set = await office.send({ method: "PATCH", url, token: office.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ customer_reference: "  Inköp 4471 / Eva " }) });
    assert.equal(set.status, 200);
    assert.equal((set.json as { customer_reference: string }).customer_reference, "Inköp 4471 / Eva");
    const detail = (await office.send({ url, token: office.token })).json as { invoice_facts: { customer_reference: string; technicians: string[] } };
    assert.equal(detail.invoice_facts.customer_reference, "Inköp 4471 / Eva");
    assert.ok(detail.invoice_facts.technicians.length > 0);
    const long = await office.send({ method: "PATCH", url, token: office.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ customer_reference: "x".repeat(101) }) });
    assert.equal(long.status, 422);
    const patrik = await signedIn("patrik@demo.se");
    const own = patrik.state().workOrders.find((item) => item.assigned_to === patrik.state().users.find((user) => user.email === "patrik@demo.se")?.id && item.status !== "invoiced");
    const refused = await patrik.send({ method: "PATCH", url: `/workshop/work-orders/${own?.id}`, token: patrik.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ customer_reference: "Annan" }) });
    assert.equal(refused.status, 403);
  });

  it("takes material for the workshop itself without a customer's order", async () => {
    const lager = await signedIn("lager@demo.se");
    const part = lager.state().parts.find((item) => item.article_number === "40-0610");
    const taken = await lager.send({ method: "POST", url: "/workshop/withdrawals", token: lager.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ part_id: part?.id, purpose: "internal", quantity: 1 }) });
    assert.equal(taken.status, 201);
    const internal = lager.state().workOrders.find((item) => item.order_number === "INTERN");
    assert.ok(internal);
    const missing = await lager.send({ method: "POST", url: "/workshop/withdrawals", token: lager.token, idempotencyKey: crypto.randomUUID(), text: JSON.stringify({ part_id: part?.id, quantity: 1 }) });
    assert.equal(missing.status, 422);
  });

  it("reads the ERP's stock balances and compares them with the demo's own", async () => {
    const office = await signedIn("kontor@demo.se");
    assert.equal(((await office.send({ url: "/workshop/integration/profiles", token: office.token })).json as unknown[]).length, 3);
    const file = new TextEncoder().encode("Artikelnr;Saldo\n40-0610;-2,5\nOKÄND-1;4\n");
    const run = await office.send({ method: "POST", url: "/workshop/integration/import-stock", token: office.token, form: { file: { name: "saldo.csv", type: "text/csv", size: file.length, bytes: file } } as never });
    assert.equal(run.status, 201);
    assert.deepEqual((run.json as { summary: Record<string, number> }).summary, { rows: 2, articles: 2, matched: 1, unknown: 1, errors: 0 });
    const comparison = (await office.send({ url: "/workshop/integration/stock-comparison", token: office.token })).json as { unknown: number; diffs: { article_number: string; theirs: string; value: string | null }[] };
    assert.equal(comparison.unknown, 1);
    assert.equal(comparison.diffs[0]?.article_number, "40-0610");
    assert.equal(comparison.diffs[0]?.theirs, "-2.5");
    const lager = await signedIn("lager@demo.se");
    assert.equal((await lager.send({ url: "/workshop/integration/stock-comparison", token: lager.token })).status, 200);
  });

  it("answers the business assistant by rules, per role", async () => {
    const office = await signedIn("kontor@demo.se");
    const briefing = (await office.send({ url: "/assistant/briefing", token: office.token })).json as { items: { key: string; source: { route: string } | null }[] };
    assert.ok(briefing.items.some((item) => item.key === "billing"));
    assert.ok(briefing.items.every((item) => !item.source || item.source.route));
    const live = (briefing as unknown as { live: { today: unknown[]; stock: { erp: { available: boolean } }; sees_prices: boolean } }).live;
    assert.ok(live.today.length > 0);
    assert.equal(live.stock.erp.available, false);
    assert.equal(live.sees_prices, true);
    const answer = (await office.send({ method: "POST", url: "/assistant/ask", token: office.token, text: JSON.stringify({ question: "Vilka jobb väntar på fakturering?" }) })).json as { mode: string; answer: string };
    assert.equal(answer.mode, "rules");
    assert.match(answer.answer, /1006/);

    const patrik = await signedIn("patrik@demo.se");
    const refused = (await patrik.send({ method: "POST", url: "/assistant/ask", token: patrik.token, text: JSON.stringify({ question: "Hur mycket är ofakturerat?" }) })).json as { refused: string[]; facts: { tool: string }[] };
    assert.equal(refused.refused.length, 1);
    assert.ok(!refused.facts.some((fact) => fact.tool === "billing"));
  });

  it("changes nothing until a proposal is approved, and does it once", async () => {
    const office = await signedIn("kontor@demo.se");
    const before = office.state().workOrders.length;
    const answer = (await office.send({ method: "POST", url: "/assistant/ask", token: office.token, text: JSON.stringify({ question: "Skapa en arbetsorder: byt hydraulslang" }) })).json as { proposals: { id: string }[] };
    assert.equal(answer.proposals.length, 1);
    assert.equal(office.state().workOrders.length, before);
    const id = answer.proposals[0]!.id;
    const done = (await office.send({ method: "POST", url: `/assistant/proposals/${id}/execute`, token: office.token })).json as { status: string };
    assert.equal(done.status, "executed");
    assert.equal(office.state().workOrders.length, before + 1);
    const again = (await office.send({ method: "POST", url: `/assistant/proposals/${id}/execute`, token: office.token })).json as { status: string };
    assert.equal(again.status, "already_executed");
    assert.equal(office.state().workOrders.length, before + 1);
    assert.ok(office.state().audit.some((entry) => entry.action === "assistant.proposal_executed"));
  });
  it("reads a Winbas list in with Lägg upp lagret, with opening balances", async () => {
    const lager = await signedIn("lager@demo.se");
    const csv = "Lagerrapport\n\nNummer;Benämning;Enhet;Lagersaldo;Pris 1;Beställningspunkt\nWB-1;Filter;st;12;450,00;4\nWB-2;Olja;l;40,5;89,00;10\n";
    const file = { name: "winbas.csv", type: "text/csv", size: csv.length, bytes: new TextEncoder().encode(csv), picture: null };
    const read = await lager.send({ method: "POST", url: "/workshop/setup-import/read", token: lager.token, form: { file } });
    assert.equal(read.status, 200);
    const description = read.json as { entity: string; source: string; suggestions: Record<string, Record<string, string | null>> };
    assert.equal(description.entity, "parts");
    assert.equal(description.source, "winbas");
    assert.equal(description.suggestions.parts?.quantity, "Lagersaldo");
    const mapping = JSON.stringify(description.suggestions.parts);
    const saved = await lager.send({ method: "POST", url: "/workshop/setup-import/save", token: lager.token, form: { file, entity: "parts", mapping } });
    assert.equal(saved.status, 200);
    assert.deepEqual((saved.json as { saved: boolean; created: number; opening_balances: number }), { ...(saved.json as object), saved: true, created: 2, opening_balances: 2 });
    const customers = await lager.send({ method: "POST", url: "/workshop/setup-import/check", token: lager.token, form: { file, entity: "customers", mapping: "{}" } });
    assert.equal(customers.status, 403);
  });

  it("mails a document in test mode and logs it", async () => {
    const kontor = await signedIn("kontor@demo.se");
    const order = kontor.state().workOrders.find((item) => item.order_number === "1006");
    const sent = await kontor.send({ method: "POST", url: `/workshop/work-orders/${order?.id}/email`, token: kontor.token, text: JSON.stringify({ document: "invoice_basis", to: ["Kund@Exempel.se"] }) });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.json, { sent_to: ["kund@exempel.se"], mode: "log" });
    assert.ok(kontor.state().audit.some((entry) => entry.action === "work_order.emailed"));
  });
  it("lets the invited workshop manager lead the workshop but not read the audit log or problem reports", async () => {
    const b = browser();
    const manager = { ...b, token: ((await b.login("verkmastare@agrohill.se", "Patrik123")).json as { access_token: string }).access_token };
    const send = (method: string, url: string, body?: object) =>
      manager.send({ method, url, token: manager.token, text: body ? JSON.stringify(body) : "" });
    assert.equal(manager.state().users.find((user) => user.email === "verkmastare@agrohill.se")?.role, "workshop_manager");
    assert.equal((await send("GET", "/audit-log")).status, 403);
    assert.equal((await send("GET", "/feedback")).status, 403);
    assert.equal((await send("GET", "/workshop/work-orders")).status, 200);
    assert.equal((await send("POST", "/users", { email: "mek@agrohill.se", password: "Starkt-Lösen-2026", role: "technician" })).status, 200);
    assert.equal((await send("POST", "/users", { email: "chef@agrohill.se", password: "Starkt-Lösen-2026", role: "customer_admin" })).status, 403);
  });
});
