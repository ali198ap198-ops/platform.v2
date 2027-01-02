// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";

import {
  ORDER_SECTIONS, PAGES, amountText, boardJobs, columnOf, menuPath, orderAddonPath, readDraft, saveDraft, typedNumber, visible, type Addon, type Board, type BoardJob,
} from "../src/addons/addons.ts";
import { parseSpoken, placesFor } from "../src/addons/voice.ts";
import { describeEntry } from "../src/admin/auditLog.ts";
import { looksUntranslated, translateBackendMessage } from "../src/shared/messages.ts";
import type { UserRole } from "../src/shared/roles.ts";

const ALL = [...new Set([...PAGES, ...ORDER_SECTIONS].map((each) => each.addon))];
const switches = (enabled: boolean): Addon[] => ALL.map((key) => ({ key, title: key, description: "", enabled }));
const slugs = (role: UserRole) => ({ pages: visible(PAGES, role, switches(true)).map((each) => each.slug), order: visible(ORDER_SECTIONS, role, switches(true)).map((each) => each.slug) });

describe("what the add-ons show", () => {
  it("is nothing at all while they are off", () => {
    for (const role of ["customer_admin", "office", "technician", "viewer"] as const) {
      assert.deepEqual(visible([...PAGES, ...ORDER_SECTIONS], role, switches(false)), []);
    }
  });
  it("keeps the economy from the technician", () => {
    const seen = slugs("technician");
    for (const slug of ["underlag", "garanti", "differenser"]) assert.ok(!seen.pages.includes(slug), slug);
    for (const slug of ["underlag", "betalare", "offert"]) assert.ok(!seen.order.includes(slug), slug);
    assert.ok(seen.order.includes("registrera") && seen.pages.includes("fragor"));
  });
  it("gives the office the basis but not the stock", () => {
    const seen = slugs("office");
    assert.ok(seen.order.includes("underlag") && seen.order.includes("offert") && !seen.order.includes("registrera") && !seen.pages.includes("differenser"));
  });
  it("opens the order that is on the screen", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    assert.equal(menuPath(`/jobb/${id}`), orderAddonPath(id));
    assert.equal(menuPath(`/arbetsordrar/${id}`), `/tillagg/order/${id}`);
    assert.equal(menuPath("/arbetsordrar/ny"), "/tillagg");
  });
});

describe("numbers", () => {
  it("are written and read the Swedish way", () => {
    assert.equal(amountText("12.5", "l"), "12,5 l");
    assert.equal(amountText(null), "–");
    assert.equal(typedNumber("1 200,50", 2), "1200.50");
    for (const wrong of ["", "0", "-2", "2,1234", "två"]) assert.equal(typedNumber(wrong), null, wrong);
  });
});

describe("a spoken row", () => {
  const cases: [string, string | null, string | null, string, string][] = [
    ["tolv komma fem liter olja från Saras bil", "12.5", "l", "olja", "saras bil"],
    ["12,5 liter olja från Saras bil.", "12.5", "l", "olja", "saras bil"],
    ["Tjugofem stycken skruv M8", "25", "st", "skruv m8", ""],
    ["två och en halv meter hydraulslang", "2.5", "m", "hydraulslang", ""],
    ["hundratjugo meter kabel", "120", "m", "kabel", ""],
    ["noll komma två fem liter fett", "0.25", "l", "fett", ""],
    ["oljefilter", null, null, "oljefilter", ""],
  ];
  for (const [text, quantity, unit, part, place] of cases) {
    it(text, () => assert.deepEqual(parseSpoken(text), { quantity, unit, part, place }));
  }

  const places = [
    { id: "1", name: "Servicebil Sara", code: "BIL-SARA", technician_id: "s" },
    { id: "2", name: "Servicebil 2", code: "BIL-2", technician_id: "p" },
    { id: "3", name: "Huvudlager", code: "HL", technician_id: null },
  ];
  const people = [{ id: "s", email: "sara@firma.se" }, { id: "p", email: "patrik@firma.se" }];
  it("finds the van by who has it, and leaves what it does not know open", () => {
    assert.deepEqual(placesFor("saras bil", places, people).map((each) => each.id), ["1"]);
    assert.deepEqual(placesFor("patriks bil", places, people).map((each) => each.id), ["2"]);
    assert.deepEqual(placesFor("huvudlager", places, people).map((each) => each.id), ["3"]);
    assert.deepEqual(placesFor("annas bil", places, people), []);
    assert.deepEqual(placesFor("bilen", places, people), []);
  });
});

describe("a draft", () => {
  it("is kept per person, remembers its order and survives rubbish", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
    const draft = { orderId: "o1", orderNumber: "1002", partId: "p", quantity: "3", locationId: "" };
    saveDraft(storage, "sara", draft);
    assert.deepEqual(readDraft(storage, "sara"), draft);
    assert.equal(readDraft(storage, "patrik"), null);
    saveDraft(storage, "sara", null);
    assert.equal(readDraft(storage, "sara"), null);
    kept.set("faltkoll.addon-draft.sara", "{trasig");
    assert.equal(readDraft(storage, "sara"), null);
  });
});

describe("the planning board", () => {
  const job = (fields: Partial<BoardJob>): BoardJob => ({
    id: "1", order_number: "1", status: "open", description: null, priority: "normal", planned_date: null, assigned_to: null, machine_number: null, model: null,
    registration_number: null, serial_number: null, customer_name: null, obstacles: [], actions: [], earliest_start: null, missing_facts: [], risk: null, ...fields,
  });
  const board: Board = {
    today: "2027-01-02", tomorrow: "2027-01-03", technicians: [],
    jobs: [job({ id: "a", planned_date: "2027-01-03", risk: "risk", serial_number: "VCE-00177" }), job({ id: "b", planned_date: "2027-01-03" }), job({ id: "c", planned_date: "2027-01-01", risk: "late" })],
  };
  it("answers what risks being late tomorrow", () => assert.deepEqual(boardJobs(board, "", true).map((each) => each.id), ["a"]));
  it("finds a job by the machine's serial number", () => assert.deepEqual(boardJobs(board, "vce 00177", false).map((each) => each.id), ["a"]));
  it("puts each job in one column", () => {
    assert.deepEqual(["2027-01-01", "2027-01-02", "2027-01-03", "2027-02-01", null].map((planned_date) => columnOf({ planned_date }, board)), ["late", "today", "tomorrow", "later", "none"]);
  });
});

describe("the add-ons' backend", () => {
  const folder = new URL("../../backend/app/workshop/addons/", import.meta.url);
  const source = readdirSync(folder).filter((name) => name.endsWith(".py")).map((name) => readFileSync(new URL(name, folder), "utf8")).join("\n");
  it("has every message in Swedish", () => {
    const constants = [...source.matchAll(/^[A-Z_]+ = "([^"]+)"$/gm)].map((found) => found[1] ?? "").filter((text) => /\s/.test(text) && !/[åäö]/.test(text));
    const missing = [...source.matchAll(/not_found\("([^"]+)"\)/g)].map((found) => `${found[1]} not found`);
    assert.ok(constants.length > 30 && missing.length > 10);
    for (const text of [...constants, ...missing]) {
      const shown = translateBackendMessage(text);
      assert.ok(shown !== text && !looksUntranslated(shown), text);
    }
  });
  it("has a line in the log for every event", () => {
    const events = [...source.matchAll(/log\(db, actor, "([a-z_]+)"/g)].map((found) => found[1]);
    assert.ok(events.length > 12);
    for (const event of [...events, "basis_supplement", "warranty_paid", "kit_active", "quote_approved"]) {
      const text = describeEntry({ id: "1", created_at: "", tenant_id: "t", actor_id: null, actor_email: null, action: "addon.recorded", entity_type: "x", entity_id: null, request_id: null, details: { event } });
      assert.notEqual(text, "Tillägg", event);
    }
  });
});
