// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createApiClient } from "../src/api/client.ts";
import { ApiError, CONNECTION_ERROR_MESSAGE } from "../src/api/errors.ts";
import { SessionExpiredError } from "../src/api/session.ts";

type Call = { path: string; init: RequestInit };

// A session whose answers the test hands out one by one.
function fakeSession() {
  const calls: Call[] = [];
  const waiting: ((response: Response) => void)[] = [];
  return {
    calls,
    fetch(path: string, init: RequestInit = {}): Promise<Response> {
      calls.push({ path, init });
      return new Promise((resolve) => waiting.push(resolve));
    },
    answer(body: unknown, status = 200, headers: Record<string, string> = { "Content-Type": "application/json" }) {
      const next = waiting.shift();
      assert.ok(next, "no request is waiting");
      next(new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers }));
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createApiClient", () => {
  it("sends JSON and parses the answer", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const result = client.request("/things", { method: "POST", body: JSON.stringify({ a: 1 }) });
    session.answer({ id: "t1" });
    assert.deepEqual(await result, { id: "t1" });
    assert.equal(new Headers(session.calls[0]?.init.headers).get("Content-Type"), "application/json");
  });

  it("leaves the Content-Type of a form to the browser", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const form = new FormData();
    form.append("file", new Blob(["x"]), "x.csv");
    const result = client.request("/upload", { method: "POST", body: form });
    session.answer({});
    await result;
    assert.equal(new Headers(session.calls[0]?.init.headers).has("Content-Type"), false);
  });

  it("throws the server's message, and a connection error without one", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const failed = client.request("/things/9");
    session.answer({ detail: "Part not found" }, 404);
    await assert.rejects(failed, (error: unknown) => error instanceof ApiError && error.status === 404 && error.message === "Part not found");

    const offline = createApiClient({ fetch: () => Promise.reject(new TypeError("Failed to fetch")) });
    await assert.rejects(offline.request("/things"), { message: CONNECTION_ERROR_MESSAGE });
    const expired = createApiClient({ fetch: () => Promise.reject(new SessionExpiredError()) });
    await assert.rejects(expired.request("/things"), SessionExpiredError);
  });

  it("returns a file answer as a File named by Content-Disposition, and never keeps it", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const result = client.request("/report.csv");
    session.answer("a;b\r\n", 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"lager.csv\"",
    });
    const file = await result;
    assert.ok(file instanceof File);
    assert.equal(file.name, "lager.csv");
    assert.equal(client.peek("/report.csv"), undefined);
  });

  it("does not share a GET sent before a change with one asked for after it", async () => {
    // Answers are handed out per call, in any order.
    const calls: { path: string; method: string; resolve: (response: Response) => void }[] = [];
    const client = createApiClient({
      fetch: (path: string, init: RequestInit = {}) =>
        new Promise<Response>((resolve) => calls.push({ path, method: init.method ?? "GET", resolve })),
    });
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

    const before = client.request("/jobs/1");
    const change = client.request("/jobs/1/start", { method: "POST" });
    calls[1]!.resolve(json({ status: "in_progress" }));
    await change;

    // The page fetches again after the change: a new request, not the old one.
    const after = client.request("/jobs/1");
    assert.equal(calls.length, 3);
    calls[0]!.resolve(json({ status: "open" }));
    assert.deepEqual(await before, { status: "open" });
    calls[2]!.resolve(json({ status: "in_progress" }));
    assert.deepEqual(await after, { status: "in_progress" });
    assert.deepEqual(client.peek("/jobs/1"), { status: "in_progress" });
  });

  it("shares one request between two GETs of the same path and keeps the answer", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const first = client.request("/parts");
    const second = client.request("/parts");
    assert.equal(session.calls.length, 1);
    session.answer([{ id: "p1" }]);
    assert.deepEqual(await first, [{ id: "p1" }]);
    assert.deepEqual(await second, [{ id: "p1" }]);
    assert.deepEqual(client.peek("/parts"), [{ id: "p1" }]);

    // A later GET asks again, and the cache holds the newest answer.
    const third = client.request("/parts");
    assert.equal(session.calls.length, 2);
    session.answer([{ id: "p2" }]);
    await third;
    assert.deepEqual(client.peek("/parts"), [{ id: "p2" }]);
  });

  it("keeps the last answer when a newer GET fails", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const first = client.request("/parts");
    session.answer([{ id: "p1" }]);
    await first;
    const failed = client.request("/parts");
    session.answer({ detail: "Internal" }, 500);
    await assert.rejects(failed);
    assert.deepEqual(client.peek("/parts"), [{ id: "p1" }]);
  });

  it("marks everything stale and tells the listeners after a change", async () => {
    let time = 1000;
    const session = fakeSession();
    const client = createApiClient(session, () => time);
    const loaded = client.request("/parts");
    session.answer([]);
    await loaded;
    assert.equal(client.isFresh("/parts", 60_000), true);
    time += 30_000;
    assert.equal(client.isFresh("/parts", 10_000), false);
    assert.equal(client.isFresh("/parts", 60_000), true);

    let told = 0;
    const stop = client.subscribe(() => (told += 1));
    const change = client.request("/parts", { method: "POST", body: "{}" });
    session.answer({ id: "p1" });
    await change;
    assert.equal(told, 1);
    assert.equal(client.isFresh("/parts", 60_000), false);
    // The stale answer is still there to show while a new one is fetched.
    assert.deepEqual(client.peek("/parts"), []);

    // A failed change tells nobody.
    const refused = client.request("/parts", { method: "POST", body: "{}" });
    session.answer({ detail: "No" }, 409);
    await assert.rejects(refused);
    assert.equal(told, 1);
    stop();
  });

  it("forgets everything on clear, including an answer still on its way", async () => {
    const session = fakeSession();
    const client = createApiClient(session);
    const kept = client.request("/me");
    session.answer({ id: "u1" });
    await kept;
    const late = client.request("/parts");
    let told = 0;
    client.subscribe(() => (told += 1));
    client.clear();
    assert.equal(told, 1);
    assert.equal(client.peek("/me"), undefined);
    session.answer([{ id: "p1" }]);
    await late;
    await tick();
    assert.equal(client.peek("/parts"), undefined);
  });
});
