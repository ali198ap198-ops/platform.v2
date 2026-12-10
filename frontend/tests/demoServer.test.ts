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
    assert.deepEqual(state.users.map((user) => user.email).sort(), ["admin@demo.se", "kontor@demo.se", "lager@demo.se", "patrik@demo.se", "sara@demo.se"]);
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
});
