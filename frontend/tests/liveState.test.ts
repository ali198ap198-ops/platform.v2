// Run with: npm test. "Dagens läge & realtidsavvikelser" and the four quick
// questions on the assistant page (src/ai/ChatPage.tsx).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LIVE_QUESTIONS, LIVE_REFRESH_MS, liveFigures, type Briefing, type LiveState } from "../src/ai/assistant.ts";

const live: LiveState = {
  generated_at: "2026-12-10T08:00:00Z",
  today: [{ key: "stock", severity: "high", title: "4 lageravvikelser", detail: "...", question: LIVE_QUESTIONS[1] }],
  stock: {
    erp: { available: false, note: "Inget företagssaldo från ERP finns ännu." },
    counts: { negative: 1, below_min: 1, count_diffs: 1, order_shortages: 1, erp_diffs: 0 },
    total: 4,
    items: [],
  },
  machines: { counts: { ok: 3, bevaka: 1, byt_snart: 2 }, items: [] },
  sees_prices: false,
};

describe("Dagens läge & realtidsavvikelser", () => {
  it("shows stock deviations and machines to replace as clear figures", () => {
    const figures = Object.fromEntries(liveFigures(live).map((f) => [f.key, f]));
    assert.equal(figures.stock?.value, 4);
    assert.equal(figures.stock?.alert, true);
    assert.equal(figures.replace?.value, 2);
    assert.equal(figures.replace?.alert, true);
    assert.equal(figures.watch?.alert, false);
  });

  it("raises no alert when all is calm", () => {
    const calm: LiveState = {
      ...live,
      stock: { ...live.stock, total: 0, counts: { negative: 0, below_min: 0, count_diffs: 0, order_shortages: 0, erp_diffs: 0 } },
      machines: { counts: { ok: 5, bevaka: 0, byt_snart: 0 }, items: [] },
    };
    assert.ok(liveFigures(calm).every((figure) => !figure.alert));
  });

  it("is optional on the briefing, so older answers still read", () => {
    const old: Briefing = { generated_at: live.generated_at, items: [] };
    assert.equal(old.live, undefined);
  });

  it("refreshes about once a minute", () => {
    assert.equal(LIVE_REFRESH_MS, 60_000);
  });
});

describe("quick questions", () => {
  it("are exactly the four asked for, in order", () => {
    assert.deepEqual(
      [...LIVE_QUESTIONS],
      [
        "Vad ska jag ta tag i först idag?",
        "Vilka lageravvikelser har vi mot företagets saldo just nu?",
        "Vilka maskiner bör bytas ut snart?",
        "Hur lång tid tar det att hämta in och åtgärda mest kritiska maskinen?",
      ],
    );
  });
});
