// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyTheme, nextTheme, readTheme } from "../src/design/theme.ts";

function memoryStore() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("theme", () => {
  it("follows the device until a choice is saved", () => {
    const store = memoryStore();
    assert.equal(readTheme(store), "auto");
    store.setItem("theme", "something else");
    assert.equal(readTheme(store), "auto");
  });

  it("saves and applies a choice, and forgets it for auto", () => {
    const store = memoryStore();
    const root = { dataset: {} as DOMStringMap };
    applyTheme("dark", root, store);
    assert.equal(root.dataset.theme, "dark");
    assert.equal(readTheme(store), "dark");
    applyTheme("auto", root, store);
    assert.equal(root.dataset.theme, undefined);
    assert.equal(readTheme(store), "auto");
  });

  it("steps through auto, light and dark", () => {
    assert.equal(nextTheme("auto"), "light");
    assert.equal(nextTheme("light"), "dark");
    assert.equal(nextTheme("dark"), "auto");
  });
});
