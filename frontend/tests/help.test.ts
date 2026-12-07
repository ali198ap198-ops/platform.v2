// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GLOSSARY, helpFor, helpSeen, markHelpSeen } from "../src/app/help.ts";
import { WORKSHOP_ROLES } from "../src/shared/roles.ts";

function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

describe("helpFor", () => {
  it("gives every workshop role a few steps", () => {
    for (const role of WORKSHOP_ROLES) {
      const guide = helpFor(role);
      assert.ok(guide.steps.length >= 2 && guide.steps.length <= 5, role);
    }
  });

  it("tells the technician how to finish a job", () => {
    assert.ok(helpFor("technician").steps.some((step) => step.includes("Klar – skicka till fakturering")));
  });
});

describe("GLOSSARY", () => {
  it("is in alphabetical order with no term twice", () => {
    const terms = GLOSSARY.map(([term]) => term);
    assert.deepEqual(terms, [...terms].sort((a, b) => a.localeCompare(b, "sv")));
    assert.equal(new Set(terms).size, terms.length);
  });
});

describe("helpSeen", () => {
  it("remembers per user that the welcome card is put away", () => {
    const storage = memoryStorage();
    assert.equal(helpSeen(storage, "patrik@demo.se"), false);
    markHelpSeen(storage, "patrik@demo.se");
    markHelpSeen(storage, "patrik@demo.se");
    assert.equal(helpSeen(storage, "patrik@demo.se"), true);
    assert.equal(helpSeen(storage, "sara@demo.se"), false);
    assert.equal(storage.getItem("faltkoll.help.seen"), "patrik@demo.se");
  });

  it("shows no card when there is no storage to remember it in", () => {
    assert.equal(helpSeen(undefined, "patrik@demo.se"), true);
  });
});
