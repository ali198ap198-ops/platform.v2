// Run with: npm test. The demo build's in-browser API (src/demo/).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEMO_PASSWORD, handle, seedState } from "../src/demo/demoServer.ts";

function session(email: string, state = seedState()) {
  const login = handle(state, "POST", "/auth/login", { email, password: DEMO_PASSWORD }, null);
  const token = (login.response.body as { access_token: string }).access_token;
  const call = (method: string, path: string, body: Record<string, unknown> = {}) =>
    handle(state, method, path, body, token).response;
  return { state, call };
}

describe("demo API", () => {
  it("refuses a wrong password", () => {
    const res = handle(seedState(), "POST", "/auth/login", { email: "patrik@demo.se", password: "x" }, null);
    assert.equal(res.response.status, 401);
  });

  it("runs the technician's job from start to invoice", () => {
    const tech = session("patrik@demo.se");
    const jobs = tech.call("GET", "/workshop/work-orders").body as { id: string; order_number: string }[];
    const job = jobs.find((j) => j.order_number === "1001")!;
    assert.equal(tech.call("POST", `/workshop/work-orders/${job.id}/start`).status, 200);

    const parts = tech.call("GET", "/workshop/parts").body as { id: string; article_number: string; stock_quantity: number }[];
    const lamp = parts.find((p) => p.article_number === "90-0001")!; // 1 in stock
    const w = tech.call("POST", "/workshop/withdrawals", { part_id: lamp.id, work_order_id: job.id, quantity: 3 });
    assert.equal(w.status, 201);
    assert.equal((w.body as { shortfall: number }).shortfall, 2);

    const done = tech.call("POST", `/workshop/work-orders/${job.id}/complete`, { work_text: "Klart." });
    assert.equal((done.body as { billed_hours: string }).billed_hours, "0.25");

    const detail = tech.call("GET", `/workshop/work-orders/${job.id}`).body as {
      total_amount: string;
      machine_history: unknown[];
    };
    assert.equal(detail.total_amount, (0.25 * 895 + 3 * 65).toFixed(2));
    assert.equal(detail.machine_history.length, 1);

    // The technician may not invoice; the office may.
    assert.equal(tech.call("POST", `/workshop/work-orders/${job.id}/invoiced`).status, 403);
    const office = session("kontor@demo.se", tech.state);
    assert.equal(office.call("POST", `/workshop/work-orders/${job.id}/invoiced`).status, 200);
  });

  it("keeps a technician off someone else's job", () => {
    const tech = session("patrik@demo.se");
    const jobs = tech.call("GET", "/workshop/work-orders").body as { id: string; order_number: string }[];
    const saras = jobs.find((j) => j.order_number === "1003")!;
    assert.equal(tech.call("POST", `/workshop/work-orders/${saras.id}/start`).status, 403);
  });

  it("numbers new work orders after the highest", () => {
    const office = session("kontor@demo.se");
    const res = office.call("POST", "/workshop/work-orders", { description: "Ny" });
    assert.equal((res.body as { order_number: string }).order_number, "1005");
  });
});
