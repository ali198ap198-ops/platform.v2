// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSession, SessionExpiredError } from "../src/api/session.ts";

type Call = { url: string; init: RequestInit };

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fakeServer(handler: (call: Call, calls: Call[]) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call, calls);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function auth(call: Call) {
  return new Headers(call.init.headers).get("Authorization");
}

describe("session", () => {
  it("stores the access token from a successful login", async () => {
    const storage = memoryStorage();
    const server = fakeServer(() => json(200, { access_token: "A1" }));
    const session = createSession({ apiUrl: "http://api", fetch: server.fetch, storage });

    const response = await session.login("a@b.se", "pw");

    assert.equal(response.status, 200);
    assert.equal(session.token(), "A1");
    assert.equal(storage.data.get("access_token"), "A1");
    assert.equal(server.calls[0]?.init.credentials, "include");
  });

  it("keeps no token after a failed login", async () => {
    const server = fakeServer(() => json(401, { detail: "Fel" }));
    const session = createSession({ apiUrl: "", fetch: server.fetch, storage: memoryStorage() });

    const response = await session.login("a@b.se", "fel");

    assert.equal(response.status, 401);
    assert.equal(session.token(), null);
  });

  it("sends the token and the cookie with API calls", async () => {
    const server = fakeServer(() => json(200, []));
    const session = createSession({
      apiUrl: "http://api", fetch: server.fetch, storage: memoryStorage({ access_token: "A1" }),
    });

    await session.fetch("/workshop/parts");

    assert.equal(server.calls[0]?.url, "http://api/workshop/parts");
    assert.equal(auth(server.calls[0]), "Bearer A1");
    assert.equal(server.calls[0]?.init.credentials, "include");
  });

  it("refreshes once on 401 and retries with the new token", async () => {
    const server = fakeServer((call) => {
      if (call.url.endsWith("/auth/refresh")) return json(200, { access_token: "A2" });
      return auth(call) === "Bearer A2" ? json(200, { ok: true }) : json(401, {});
    });
    const session = createSession({
      apiUrl: "", fetch: server.fetch, storage: memoryStorage({ access_token: "A1" }),
    });

    const response = await session.fetch("/auth/me");

    assert.equal(response.status, 200);
    assert.equal(session.token(), "A2");
    assert.deepEqual(server.calls.map((c) => c.url), ["/auth/me", "/auth/refresh", "/auth/me"]);
  });

  it("shares one refresh between parallel requests", async () => {
    let refreshes = 0;
    const server = fakeServer(async (call) => {
      if (call.url.endsWith("/auth/refresh")) {
        refreshes += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return json(200, { access_token: "A2" });
      }
      return auth(call) === "Bearer A2" ? json(200, {}) : json(401, {});
    });
    const session = createSession({
      apiUrl: "", fetch: server.fetch, storage: memoryStorage({ access_token: "old" }),
    });

    const results = await Promise.all([session.fetch("/a"), session.fetch("/b"), session.fetch("/c")]);

    assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
    assert.equal(refreshes, 1);
  });

  it("ends the session when the refresh is refused", async () => {
    const storage = memoryStorage({ access_token: "A1" });
    const server = fakeServer(() => json(401, {}));
    const session = createSession({ apiUrl: "", fetch: server.fetch, storage });
    let ended = 0;
    session.onEnded(() => { ended += 1; });

    await assert.rejects(session.fetch("/auth/me"), SessionExpiredError);

    assert.equal(ended, 1);
    assert.equal(session.token(), null);
    assert.equal(storage.data.has("access_token"), false);
  });

  it("does not loop when the retried request is refused again", async () => {
    const server = fakeServer((call) =>
      call.url.endsWith("/auth/refresh") ? json(200, { access_token: "A2" }) : json(401, {}),
    );
    const session = createSession({ apiUrl: "", fetch: server.fetch, storage: memoryStorage() });

    await assert.rejects(session.fetch("/x"), SessionExpiredError);
    assert.equal(server.calls.length, 3);
  });

  it("passes other errors through untouched", async () => {
    const server = fakeServer(() => json(403, { detail: "Nej" }));
    const session = createSession({ apiUrl: "", fetch: server.fetch, storage: memoryStorage() });

    const response = await session.fetch("/x");

    assert.equal(response.status, 403);
    assert.equal(server.calls.length, 1);
  });

  it("logout clears the token even if the server cannot be reached", async () => {
    const storage = memoryStorage({ access_token: "A1" });
    const fetch = (async () => { throw new TypeError("offline"); }) as typeof globalThis.fetch;
    const session = createSession({ apiUrl: "", fetch, storage });

    await assert.rejects(session.logout());

    assert.equal(session.token(), null);
  });

  it("keeps caller headers such as Content-Type", async () => {
    const server = fakeServer(() => json(200, {}));
    const session = createSession({ apiUrl: "", fetch: server.fetch, storage: memoryStorage({ access_token: "A1" }) });

    await session.fetch("/x", { method: "POST", headers: { "Content-Type": "application/json" } });

    const headers = new Headers(server.calls[0]?.init.headers);
    assert.equal(headers.get("Content-Type"), "application/json");
    assert.equal(headers.get("Authorization"), "Bearer A1");
  });
});
