// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildUserDirectory,
  byUserLabel,
  creatorLabel,
  personName,
  UNKNOWN_CREATOR_LABEL,
  userLabel,
} from "../src/shared/utils.ts";

const me = { id: "me" };
const directory = buildUserDirectory([
  { id: "tech", email: "demo-technician@example.com" },
  { id: "admin", email: "admin@example.com" },
]);

describe("userLabel", () => {
  it("shows the signed-in user as Du", () => {
    assert.equal(userLabel("me", me, directory), "Du");
  });

  it("shows the name of a user in the directory", () => {
    assert.equal(userLabel("tech", me, directory), "Demo Technician");
  });

  it("shows a user missing from the directory as unknown, never a raw id", () => {
    const label = userLabel("0aaa5c19-1838-4f4c-a23b-50b0724e1887", me, directory);
    assert.equal(label, "Okänd användare");
    assert.ok(!label.includes("0aaa5c19"));
  });

  it("shows a dash when there is no user", () => {
    assert.equal(userLabel(null, me, directory), "–");
  });

  it("works without a directory", () => {
    assert.equal(userLabel("tech", me), "Okänd användare");
  });
});

describe("creatorLabel", () => {
  it("shows a historical reconciliation without creator as unknown before tracking", () => {
    assert.equal(creatorLabel(null, me, directory), UNKNOWN_CREATOR_LABEL);
    assert.equal(UNKNOWN_CREATOR_LABEL, "Okänd (före spårning)");
  });

  it("shows the signed-in creator as Du", () => {
    assert.equal(creatorLabel("me", me, directory), "Du");
  });

  it("shows the name of a creator in the directory", () => {
    assert.equal(creatorLabel("admin", me, directory), "Admin");
  });

  it("shows a creator missing from the directory as unknown, never a raw id", () => {
    const label = creatorLabel("0aaa5c19-1838-4f4c-a23b-50b0724e1887", me, directory);
    assert.equal(label, "Okänd användare");
    assert.ok(!label.includes("0aaa5c19"));
  });
});

describe("byUserLabel", () => {
  it("reads after \"av\": dig, the name, or an unknown user", () => {
    assert.equal(byUserLabel("me", me, directory), "dig");
    assert.equal(byUserLabel("tech", me, directory), "Demo Technician");
    assert.equal(byUserLabel("gone", me, directory), "okänd användare");
  });
});

describe("personName", () => {
  it("makes a name from the part before @", () => {
    assert.equal(personName("patrik@demo.se"), "Patrik");
    assert.equal(personName("anna.berg@firma.se"), "Anna Berg");
    assert.equal(personName("ÅSA_ÖBERG@firma.se"), "Åsa Öberg");
  });

  it("keeps the email when the part before @ is not a name", () => {
    assert.equal(personName("tekniker2@firma.se"), "tekniker2@firma.se");
    assert.equal(personName("@firma.se"), "@firma.se");
  });
});
