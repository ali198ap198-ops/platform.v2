import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { EMPTY_WEDGE, feedKey, isTypingTarget, SCANNER_KEY_GAP_MS, type WedgeState } from "../src/shared/scannerInput.ts";

/** Feeds the keys one after another, `gap` ms apart, and returns the codes read. */
function type(keys: string[], gap: number, start: WedgeState = EMPTY_WEDGE): { codes: string[]; state: WedgeState } {
  let state = start;
  const codes: string[] = [];
  keys.forEach((key, i) => {
    const result = feedKey(state, key, 1000 + i * gap);
    state = result.state;
    if (result.code !== null) codes.push(result.code);
  });
  return { codes, state };
}

describe("hand scanner input", () => {
  it("reads a fast burst that ends with Enter as a code", () => {
    assert.deepEqual(type([..."7310865004703", "Enter"], 8).codes, ["7310865004703"]);
  });

  it("does not take a person's typing for a code", () => {
    assert.deepEqual(type([..."10-4410", "Enter"], SCANNER_KEY_GAP_MS + 90).codes, []);
  });

  it("ignores codes shorter than three characters", () => {
    assert.deepEqual(type(["4", "2", "Enter"], 5).codes, []);
  });

  it("starts over after a pause, so a stray key before the scan is not part of the code", () => {
    let state = feedKey(EMPTY_WEDGE, "x", 0).state;
    const codes: string[] = [];
    for (const [i, key] of [..."ABC123", "Enter"].entries()) {
      const result = feedKey(state, key, 5000 + i * 10);
      state = result.state;
      if (result.code !== null) codes.push(result.code);
    }
    assert.deepEqual(codes, ["ABC123"]);
  });

  it("ignores Shift and other keys that type nothing", () => {
    assert.deepEqual(type(["Shift", "A", "Shift", "B", "C", "Enter"], 5).codes, ["ABC"]);
  });

  it("empties the buffer after Enter", () => {
    const { state } = type([..."ABC", "Enter"], 5);
    assert.deepEqual(state, EMPTY_WEDGE);
  });
});

describe("isTypingTarget", () => {
  const element = (match: boolean) => ({ closest: (selector: string) => (match && selector.includes("input") ? {} : null) });

  it("is true inside a field", () => {
    assert.equal(isTypingTarget(element(true) as unknown as EventTarget), true);
  });

  it("is false elsewhere and for no target", () => {
    assert.equal(isTypingTarget(element(false) as unknown as EventTarget), false);
    assert.equal(isTypingTarget(null), false);
    assert.equal(isTypingTarget({} as EventTarget), false);
  });
});
