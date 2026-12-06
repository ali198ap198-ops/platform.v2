// Run with: npm test  (node --test; Node strips the TypeScript types).
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createApiClient, isQueued } from "../src/api/client.ts";
import { ConnectionError } from "../src/api/errors.ts";
import { RESPONSE_MAX_AGE_MS, openOfflineDb } from "../src/offline/idb.ts";
import { classify, requestOf, toQueuedBody, withPressTime, withTextTime, type QueueEntry } from "../src/offline/queue.ts";
import { createOfflineStore } from "../src/offline/store.ts";

const JOB = "11111111-2222-4333-8444-555555555555";
const COUNT = "66666666-7777-4888-9999-000000000000";

function freshDb() {
  const db = openOfflineDb(new IDBFactory());
  assert.ok(db);
  return db;
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("classify", () => {
  const none = { kind: "none" } as const;

  it("queues the clock, travel, photos and counting by path", () => {
    assert.deepEqual(classify("POST", `/workshop/work-orders/${JOB}/start`, none), { kind: "start", target: JOB });
    assert.deepEqual(classify("post", `/workshop/work-orders/${JOB}/pause`, none), { kind: "pause", target: JOB });
    assert.deepEqual(classify("POST", `/workshop/work-orders/${JOB}/complete`, none), { kind: "complete", target: JOB });
    assert.deepEqual(classify("POST", `/workshop/work-orders/${JOB}/charges`, none), { kind: "charge", target: JOB });
    assert.deepEqual(classify("POST", `/workshop/work-orders/${JOB}/photos`, none), { kind: "photo", target: JOB });
    assert.deepEqual(classify("POST", `/workshop/stock-counts/${COUNT}/entries`, none), { kind: "count", target: COUNT });
  });

  it("queues material by the work order in the body", () => {
    const body = { kind: "json", json: { part_id: "p", work_order_id: JOB, quantity: 1 } } as const;
    assert.deepEqual(classify("POST", "/workshop/withdrawals", body), { kind: "withdrawal", target: JOB });
    assert.deepEqual(classify("POST", "/workshop/returns", body), { kind: "return", target: JOB });
    assert.equal(classify("POST", "/workshop/withdrawals", { kind: "json", json: { part_id: "p", quantity: 1 } }), null);
  });

  it("queues only the work text of a work order, nothing the office plans", () => {
    const text = { kind: "json", json: { work_text: "Bytt", work_text_based_on: "" } } as const;
    assert.deepEqual(classify("PATCH", `/workshop/work-orders/${JOB}`, text), { kind: "text", target: JOB });
    assert.equal(classify("PATCH", `/workshop/work-orders/${JOB}`, { kind: "json", json: { priority: "high" } }), null);
    assert.equal(
      classify("PATCH", `/workshop/work-orders/${JOB}`, { kind: "json", json: { work_text: "x", assigned_to: null } }),
      null,
    );
  });

  it("needs a connection for everything else", () => {
    assert.equal(classify("POST", "/workshop/receipts", none), null);
    assert.equal(classify("DELETE", `/workshop/work-orders/${JOB}/charges/abc`, none), null);
    assert.equal(classify("POST", `/workshop/work-orders/${JOB}/invoiced`, none), null);
    assert.equal(classify("GET", `/workshop/work-orders/${JOB}/start`, none), null);
  });
});

describe("queued bodies", () => {
  it("keeps JSON, forms with files, and no body", async () => {
    assert.deepEqual(toQueuedBody(undefined), { kind: "none" });
    assert.deepEqual(toQueuedBody('{"a":1}'), { kind: "json", json: { a: 1 } });
    assert.equal(toQueuedBody("not json"), null);
    const form = new FormData();
    form.append("kind", "damage");
    form.append("file", new Blob(["jpeg"], { type: "image/jpeg" }), "foto.jpg");
    const body = toQueuedBody(form);
    assert.ok(body && body.kind === "form");
    assert.equal(body.fields.length, 2);

    const entry = { id: "key-1", method: "POST", body } as QueueEntry;
    const request = requestOf(entry);
    assert.equal(new Headers(request.headers).get("Idempotency-Key"), "key-1");
    assert.ok(request.body instanceof FormData);
    const file = request.body.get("file");
    assert.ok(file instanceof Blob);
    assert.equal(await file.text(), "jpeg");
    assert.equal(request.body.get("kind"), "damage");
  });

  it("gives presses of the clock and texts the time they were made", () => {
    const at = Date.UTC(2026, 11, 6, 9, 30);
    assert.deepEqual(withPressTime("start", { kind: "none" }, at), { kind: "json", json: { at: "2026-12-06T09:30:00.000Z" } });
    assert.deepEqual(withPressTime("complete", { kind: "json", json: {} }, at), {
      kind: "json",
      json: { at: "2026-12-06T09:30:00.000Z" },
    });
    assert.deepEqual(withPressTime("charge", { kind: "none" }, at), { kind: "none" });
    const text = withTextTime("text", { kind: "json", json: { work_text: "x" } }, at);
    assert.deepEqual(text, { kind: "json", json: { work_text: "x", work_text_edited_at: "2026-12-06T09:30:00.000Z" } });
    const already = { kind: "json", json: { work_text: "x", work_text_edited_at: "2026-12-06T08:00:00.000Z" } } as const;
    assert.equal(withTextTime("text", already, at), already);
  });
});

describe("openOfflineDb", () => {
  it("keeps answers per user, and forgets a user's on sign-out and old ones", async () => {
    const db = freshDb();
    await db.saveResponse("u1", "/workshop/parts", [{ id: "p" }], 1000);
    await db.saveResponse("u2", "/workshop/parts", [{ id: "q" }], 1000);
    assert.deepEqual((await db.loadResponse("u1", "/workshop/parts", 2000))?.data, [{ id: "p" }]);
    assert.equal(await db.loadResponse("u1", "/workshop/parts", 1000 + RESPONSE_MAX_AGE_MS + 1), undefined);

    await db.forgetResponses("u1", 2000);
    assert.equal(await db.loadResponse("u1", "/workshop/parts", 2000), undefined);
    assert.deepEqual((await db.loadResponse("u2", "/workshop/parts", 2000))?.data, [{ id: "q" }]);

    await db.forgetResponses(null, 1000 + RESPONSE_MAX_AGE_MS + 1);
    assert.equal(await db.loadResponse("u2", "/workshop/parts", 2000), undefined);
  });

  it("is null without IndexedDB", () => {
    assert.equal(openOfflineDb(null), null);
  });
});

// A session that fails while `offline` is set and answers from `answers`.
function fakeSession(answers: Map<string, () => Response>) {
  const state = { offline: false, calls: [] as { path: string; init: RequestInit }[] };
  return {
    state,
    fetch(path: string, init: RequestInit = {}): Promise<Response> {
      state.calls.push({ path, init });
      if (state.offline) return Promise.reject(new TypeError("Failed to fetch"));
      const answer = answers.get(`${init.method ?? "GET"} ${path}`);
      return Promise.resolve(answer ? answer() : new Response("{}", { status: 404 }));
    },
  };
}

const json = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function setup(answers = new Map<string, () => Response>()) {
  const db = freshDb();
  let clock = 1_000_000;
  const store = createOfflineStore(db, { now: () => clock, remember: memoryStorage() });
  await store.setUser("tech-1");
  const session = fakeSession(answers);
  const client = createApiClient(session, () => clock, store);
  store.setDeliver(client.deliver);
  return { db, store, session, client, tick: (ms: number) => (clock += ms) };
}

describe("the API client with the phone's storage", () => {
  it("sends every change with an Idempotency-Key, and keeps one it was given", async () => {
    const { session, client } = await setup(new Map([["POST /x", json({ ok: true })]]));
    await client.request("/x", { method: "POST", body: "{}" });
    await client.request("/x", { method: "POST", body: "{}", headers: { "Idempotency-Key": "given" } });
    const [first, second] = session.state.calls;
    assert.match(new Headers(first?.init.headers).get("Idempotency-Key") ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(new Headers(second?.init.headers).get("Idempotency-Key"), "given");
  });

  it("answers a GET without a connection with what was kept", async () => {
    const { session, client, store } = await setup(new Map([["GET /workshop/parts", json([{ id: "p1" }])]]));
    assert.deepEqual(await client.request("/workshop/parts"), [{ id: "p1" }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.clear();
    session.state.offline = true;

    assert.deepEqual(await client.request("/workshop/parts"), [{ id: "p1" }]);
    assert.equal(store.state().online, false);
    await assert.rejects(client.request("/workshop/never-fetched"), ConnectionError);
  });

  it("queues a change that may wait when the connection is lost, with the same key", async () => {
    const { session, client, store } = await setup();
    session.state.offline = true;
    const result = await client.request(`/workshop/work-orders/${JOB}/start`, { method: "POST", queue: true });

    assert.ok(isQueued(result));
    const [entry] = store.state().entries;
    assert.equal(entry?.id, result.id);
    assert.equal(new Headers(session.state.calls[0]?.init.headers).get("Idempotency-Key"), result.id);
    assert.equal(entry?.kind, "start");
    assert.deepEqual(entry?.body, { kind: "json", json: { at: new Date(1_000_000).toISOString() } });
  });

  it("queues without trying when the phone knows it is offline", async () => {
    const { session, client, store } = await setup();
    store.setNetwork(false);
    const result = await client.request(`/workshop/work-orders/${JOB}/charges`, {
      method: "POST",
      queue: true,
      body: JSON.stringify({ kind: "mileage", quantity: 12 }),
    });
    assert.ok(isQueued(result));
    assert.equal(session.state.calls.length, 0);
  });

  it("does not queue what was not asked to wait, or what needs a connection", async () => {
    const { session, client, store } = await setup();
    session.state.offline = true;
    await assert.rejects(client.request(`/workshop/work-orders/${JOB}/start`, { method: "POST" }), ConnectionError);
    await assert.rejects(client.request("/workshop/receipts", { method: "POST", queue: true, body: "{}" }), ConnectionError);
    assert.equal(store.state().entries.length, 0);
  });
});

describe("the sync", () => {
  it("sends waiting changes oldest first with their keys and removes them", async () => {
    const answers = new Map([
      [`POST /workshop/work-orders/${JOB}/start`, json({ id: JOB })],
      [`POST /workshop/work-orders/${JOB}/pause`, json({ id: JOB })],
    ]);
    const { session, client, store, db, tick } = await setup(answers);
    session.state.offline = true;
    const start = await client.request(`/workshop/work-orders/${JOB}/start`, { method: "POST", queue: true });
    tick(60_000);
    const pause = await client.request(`/workshop/work-orders/${JOB}/pause`, { method: "POST", queue: true });
    assert.ok(isQueued(start) && isQueued(pause));
    session.state.offline = false;
    session.state.calls.length = 0;

    await store.sync();

    assert.deepEqual(
      session.state.calls.map((call) => [call.path.split("/").at(-1), new Headers(call.init.headers).get("Idempotency-Key")]),
      [
        ["start", start.id],
        ["pause", pause.id],
      ],
    );
    assert.equal(store.state().entries.length, 0);
    assert.deepEqual(await db.entries(), []);
    assert.notEqual(store.state().lastDelivered, null);
  });

  it("keeps a refused change with the reason, sends the rest, and can retry or remove it", async () => {
    let closed = true;
    const answers = new Map([
      [
        `POST /workshop/work-orders/${JOB}/charges`,
        () =>
          closed
            ? new Response(JSON.stringify({ detail: "The work order is completed. Reopen it first." }), { status: 409 })
            : json({ id: "c1" })(),
      ],
      [`POST /workshop/stock-counts/${COUNT}/entries`, json([])],
    ]);
    const { session, client, store } = await setup(answers);
    store.setNetwork(false);
    await client.request(`/workshop/work-orders/${JOB}/charges`, { method: "POST", queue: true, body: '{"kind":"callout","quantity":1}' });
    await client.request(`/workshop/stock-counts/${COUNT}/entries`, { method: "POST", queue: true, body: '{"entries":[]}' });
    store.setNetwork(true);

    await store.sync();

    const [refused, ...rest] = store.state().entries;
    assert.equal(rest.length, 0);
    assert.equal(refused?.state, "failed");
    assert.equal(refused?.error, "The work order is completed. Reopen it first.");

    closed = false;
    await store.retry(refused?.id ?? "");
    assert.equal(store.state().entries.length, 0);
    assert.ok(session.state.calls.length >= 3);
  });

  it("stops at a lost connection or a failing server and keeps the change", async () => {
    const answers = new Map([[`POST /workshop/work-orders/${JOB}/pause`, () => new Response("{}", { status: 503 })]]);
    const { session, client, store } = await setup(answers);
    store.setNetwork(false);
    await client.request(`/workshop/work-orders/${JOB}/pause`, { method: "POST", queue: true });
    store.setNetwork(true);

    await store.sync();
    assert.equal(store.state().entries[0]?.state, "pending");
    assert.equal(store.state().entries[0]?.attempts, 1);

    session.state.offline = true;
    await store.sync();
    assert.equal(store.state().entries[0]?.state, "pending");
  });

  it("treats 'already saved' as delivered", async () => {
    const answers = new Map([
      [
        `POST /workshop/work-orders/${JOB}/start`,
        () => new Response(JSON.stringify({ detail: "The change was already saved" }), { status: 409 }),
      ],
    ]);
    const { client, store } = await setup(answers);
    store.setNetwork(false);
    await client.request(`/workshop/work-orders/${JOB}/start`, { method: "POST", queue: true });
    store.setNetwork(true);

    await store.sync();
    assert.equal(store.state().entries.length, 0);
  });

  it("sends only the signed-in user's changes, and keeps the others'", async () => {
    const { client, store, session } = await setup(new Map([[`POST /workshop/work-orders/${JOB}/start`, json({})]]));
    store.setNetwork(false);
    await client.request(`/workshop/work-orders/${JOB}/start`, { method: "POST", queue: true });
    await store.signOut();
    await store.setUser("tech-2");
    store.setNetwork(true);
    session.state.calls.length = 0;

    await store.sync();
    assert.equal(session.state.calls.length, 0);
    assert.equal(store.state().entries.length, 0);

    await store.setUser("tech-1");
    assert.equal(store.state().entries.length, 1);
    await store.sync();
    assert.equal(store.state().entries.length, 0);
  });

  it("forgets the user's kept answers on sign-out", async () => {
    const { client, store, session } = await setup(new Map([["GET /workshop/parts", json([{ id: "p1" }])]]));
    await client.request("/workshop/parts");
    await new Promise((resolve) => setTimeout(resolve, 10));
    await store.signOut();
    await store.setUser("tech-1");
    client.clear();
    session.state.offline = true;

    await assert.rejects(client.request("/workshop/parts"), ConnectionError);
  });

  it("remembers the user of the tab for a reload without a connection", async () => {
    const remember = memoryStorage();
    const db = freshDb();
    const first = createOfflineStore(db, { remember });
    await first.setUser("tech-1");
    await db.saveResponse("tech-1", "/auth/me", { id: "tech-1" }, Date.now());

    const reloaded = createOfflineStore(db, { remember });
    assert.deepEqual(await reloaded.load("/auth/me"), { id: "tech-1" });
  });
});
