// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { customerFields, jobFields, machineFields, matchesSearch, searchList, searchWords, squash } from "../src/shared/search.ts";
import type { Customer, Job, Machine } from "../src/shared/jobTypes";

const owner = { id: "c1", name: "Ekholms Åkeri AB", customer_number: "10045", phone: "070-174 06 11", address: "Storgatan 1, Umeå", email: null, org_number: "556677-8899" } as Customer;
const c63 = { id: "m1", machine_number: "2192", model: "C63", registration_number: "ABC 123", year: 2019, customer_id: "c1" } as Machine;
const volvo = { id: "m2", machine_number: "MK-1001", model: "Volvo L60H", registration_number: null, year: null, customer_id: "c1" } as Machine;

describe("search", () => {
  it("ignores case, spaces, hyphens and dots", () => {
    assert.equal(squash(" MK-2192. "), "mk2192");
    assert.deepEqual(searchWords("  2192   C63 "), ["2192", "c63"]);
  });

  it("finds a machine by its MK number, its model or both, in any order", () => {
    for (const query of ["2192", "c63", "C63", "2192 c63", "c63 2192", "2192c63", "C 63", "c6"]) {
      assert.ok(matchesSearch(query, machineFields(c63, owner)), query);
    }
    assert.ok(!matchesSearch("c64", machineFields(c63, owner)));
    assert.ok(!matchesSearch("2192 l60", machineFields(c63, owner)));
  });

  it("finds a machine by reg.nr, year and owner", () => {
    assert.ok(matchesSearch("abc123", machineFields(c63, owner)));
    assert.ok(matchesSearch("2019", machineFields(c63, owner)));
    assert.ok(matchesSearch("ekholm c63", machineFields(c63, owner)));
    assert.ok(matchesSearch("mk1001", machineFields(volvo, owner)));
    assert.ok(matchesSearch("1001", machineFields(volvo, owner)));
  });

  it("puts the closest match first", () => {
    const longer = { ...c63, id: "m3", machine_number: "21920", model: "Volvo EC63" } as Machine;
    const hits = searchList([longer, c63, volvo], "2192", (m) => machineFields(m));
    assert.deepEqual(hits.map((m) => m.id), ["m1", "m3"]);
    assert.deepEqual(searchList([volvo, c63], "", (m) => machineFields(m)).map((m) => m.id), ["m2", "m1"]);
  });

  it("finds customers by number, phone and org.nr", () => {
    assert.ok(matchesSearch("10045", customerFields(owner)));
    assert.ok(matchesSearch("0701740611", customerFields(owner)));
    assert.ok(matchesSearch("5566778899", customerFields(owner)));
    assert.ok(matchesSearch("åkeri umeå", customerFields(owner)));
    assert.ok(!matchesSearch("lindqvist", customerFields(owner)));
  });

  it("finds a work order by its machine and customer", () => {
    const job = { id: "j1", order_number: "1006", description: "Läcker hydraulolja", customer_reference: "PO 55" } as Job;
    assert.ok(matchesSearch("c63", jobFields(job, c63, owner)));
    assert.ok(matchesSearch("hydraul 2192", jobFields(job, c63, owner)));
    assert.ok(matchesSearch("1006", jobFields(job, c63, owner)));
    assert.ok(matchesSearch("po55", jobFields(job, c63, owner)));
    assert.ok(!matchesSearch("c63", jobFields(job)));
  });
});
