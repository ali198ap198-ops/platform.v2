// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EMPTY_CUSTOMER_FORM,
  EMPTY_MACHINE_FORM,
  activeMachines,
  customerForm,
  customerPayload,
  customerTermsText,
  machineForm,
  machinePayload,
} from "../src/office/registryLogic.ts";
import type { Customer, Machine } from "../src/shared/jobTypes";

function customer(overrides: Partial<Customer>): Customer {
  return {
    id: "c1",
    name: "Åkeri AB",
    customer_number: null,
    phone: null,
    address: null,
    email: null,
    org_number: null,
    hourly_rate: null,
    parts_discount_percent: "0.00",
    terms: null,
    archived_at: null,
    created_at: "2026-12-01T08:00:00Z",
    ...overrides,
  };
}

function machine(overrides: Partial<Machine>): Machine {
  return {
    id: "m1",
    machine_number: "MK-0877",
    model: "Scania R450",
    registration_number: null,
    year: null,
    customer_id: "c1",
    notes: null,
    archived_at: null,
    created_at: "2026-12-01T08:00:00Z",
    ...overrides,
  };
}

describe("customers", () => {
  it("round-trips a customer through the form", () => {
    const stored = customer({
      customer_number: "K100",
      phone: "070-174 06 01",
      hourly_rate: "750.00",
      parts_discount_percent: "10.00",
      terms: "30 dagar",
    });
    const form = customerForm(stored);
    assert.equal(form.hourly_rate, "750");
    assert.equal(form.parts_discount_percent, "10");
    assert.deepEqual(customerPayload(form), {
      body: {
        name: "Åkeri AB",
        customer_number: "K100",
        phone: "070-174 06 01",
        address: null,
        email: null,
        org_number: null,
        hourly_rate: "750.00",
        parts_discount_percent: "10.00",
        terms: "30 dagar",
      },
    });
  });

  it("leaves no discount empty in the form and sends it as zero", () => {
    assert.equal(customerForm(customer({})).parts_discount_percent, "");
    const payload = customerPayload({ ...EMPTY_CUSTOMER_FORM, name: " Ny kund " });
    assert.ok("body" in payload);
    assert.equal(payload.body.name, "Ny kund");
    assert.equal(payload.body.parts_discount_percent, "0.00");
    assert.equal(payload.body.hourly_rate, null);
  });

  it("explains what is wrong", () => {
    assert.deepEqual(customerPayload(EMPTY_CUSTOMER_FORM), { problem: "Kunden måste ha ett namn." });
    assert.deepEqual(customerPayload({ ...EMPTY_CUSTOMER_FORM, name: "A", email: "kontor@" }), {
      problem: "E-postadressen ser inte rätt ut.",
    });
    assert.deepEqual(customerPayload({ ...EMPTY_CUSTOMER_FORM, name: "A", parts_discount_percent: "110" }), {
      problem: "Rabatt: Högst 100 %.",
    });
  });

  it("sums up the customer's own prices", () => {
    assert.equal(customerTermsText(customer({})), "");
    assert.equal(
      customerTermsText(customer({ hourly_rate: "750.00", parts_discount_percent: "12.50" })),
      "Timpris 750 kr · 12,5 % rabatt på artiklar",
    );
  });
});

describe("machines", () => {
  it("round-trips a machine through the form", () => {
    const stored = machine({ year: 2019, registration_number: "KLM 482", notes: "Retarder" });
    assert.deepEqual(machinePayload(machineForm(stored)), {
      body: {
        machine_number: "MK-0877",
        model: "Scania R450",
        registration_number: "KLM 482",
        year: 2019,
        customer_id: "c1",
        notes: "Retarder",
      },
    });
  });

  it("requires a number, a model and an owner, and a sensible year", () => {
    assert.deepEqual(machinePayload(EMPTY_MACHINE_FORM), { problem: "Ange maskinens MK-nummer." });
    const form = { ...EMPTY_MACHINE_FORM, machine_number: "MK-1", model: "X" };
    assert.deepEqual(machinePayload(form), { problem: "Välj vem som äger maskinen." });
    assert.ok("problem" in machinePayload({ ...form, customer_id: "c1", year: "19" }));
    assert.ok("body" in machinePayload({ ...form, customer_id: "c1", year: "" }));
  });

  it("offers only machines that can get a new order, plus the order's own", () => {
    const customers = [customer({}), customer({ id: "c2", name: "Gammal", archived_at: "2026-12-02T08:00:00Z" })];
    const machines = [
      machine({ id: "m2", machine_number: "MK-0900" }),
      machine({ id: "m1", machine_number: "MK-0100" }),
      machine({ id: "m3", machine_number: "MK-0300", archived_at: "2026-12-02T08:00:00Z" }),
      machine({ id: "m4", machine_number: "MK-0400", customer_id: "c2" }),
    ];
    assert.deepEqual(
      activeMachines(machines, customers).map((m) => m.id),
      ["m1", "m2"],
    );
    assert.deepEqual(
      activeMachines(machines, customers, "m3").map((m) => m.id),
      ["m1", "m3", "m2"],
    );
  });
});

describe("customer summaries", () => {
  it("counts active machines, open jobs and jobs to invoice per owner", async () => {
    const { customerSummaries, customerSummaryText, townOf } = await import("../src/office/registryLogic.ts");
    const summaries = customerSummaries(
      [
        { id: "m1", customer_id: "c1", archived_at: null },
        { id: "m2", customer_id: "c1", archived_at: null },
        { id: "m3", customer_id: "c1", archived_at: "2026-01-01" },
        { id: "m4", customer_id: "c2", archived_at: null },
      ],
      [
        { machine_id: "m1", status: "open" },
        { machine_id: "m2", status: "in_progress" },
        { machine_id: "m3", status: "completed" },
        { machine_id: "m4", status: "invoiced" },
        { machine_id: null, status: "open" },
      ],
    );
    assert.deepEqual(summaries.get("c1"), { machines: 2, open: 2, toInvoice: 1 });
    assert.equal(customerSummaryText(summaries.get("c1")), "2 maskiner · 2 öppna jobb · 1 att fakturera");
    assert.equal(customerSummaryText(summaries.get("c2")), "1 maskin");
    assert.equal(customerSummaryText(undefined), "Inga maskiner");
    assert.equal(townOf("Industrivägen 4, 745 37 Enköping"), "Enköping");
    assert.equal(townOf(null), "");
  });
});
