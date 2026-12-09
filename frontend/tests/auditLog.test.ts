// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AUDIT_FILTERS,
  auditLogPath,
  describeActor,
  describeEntry,
  swedishNumber,
  type AuditEntry,
} from "../src/admin/auditLog.ts";

function entry(action: string, details: Record<string, unknown>, actor: string | null = "chef@firma.se"): AuditEntry {
  return {
    id: "1",
    created_at: "2026-12-05T12:00:00Z",
    tenant_id: "t",
    actor_id: actor ? "a" : null,
    actor_email: actor,
    action,
    entity_type: "user",
    entity_id: "e",
    details,
    request_id: null,
  };
}

describe("describeEntry", () => {
  it("names roles in Swedish", () => {
    assert.equal(
      describeEntry(entry("user.role_changed", { email: "a@firma.se", from: "technician", to: "warehouse" })),
      "Ändrade rollen för a@firma.se från Tekniker till Lagermedarbetare",
    );
  });

  it("writes prices and hours with a decimal comma", () => {
    // Entries from before purchase prices were logged have no "price".
    assert.equal(
      describeEntry(entry("part.price_changed", { article_number: "P-1", from: "100.00", to: "125.50" })),
      "Ändrade försäljningspriset på P-1 från 100,00 kr till 125,50 kr",
    );
    assert.equal(
      describeEntry(entry("part.price_changed", { article_number: "P-1", price: "purchase", from: null, to: "61.50" })),
      "Ändrade inköpspriset på P-1 från inget till 61,50 kr",
    );
    assert.equal(
      describeEntry(entry("work_order.hours_adjusted", { order_number: "1001", from: "1.00", to: "1.25" })),
      "Justerade timmarna på order 1001 från 1,00 h till 1,25 h",
    );
  });

  it("describes removed travel rows and photos, and whose they were", () => {
    const removed = (action: string, details: Record<string, unknown>) => ({
      ...entry(action, details),
      actor_id: "u-office",
    });
    assert.equal(
      describeEntry(removed("work_order.charge_removed", { order_number: "1001", kind: "mileage", quantity: "84.50", added_by: "u-office" })),
      "Tog bort raden Milersättning 84,5 km från order 1001",
    );
    assert.equal(
      describeEntry(removed("work_order.photo_removed", { order_number: "1001", kind: "nameplate", added_by: "u-tech" })),
      "Tog bort ett foto (typskylt) från order 1001, tillagd av en annan användare",
    );
  });

  it("describes every adjustment of an invoice basis", () => {
    assert.equal(
      describeEntry(entry("work_order.rate_adjusted", { order_number: "1001", from: null, to: "950.00" })),
      "Ändrade timpriset på order 1001 från kundens eller företagets till 950,00 kr",
    );
    assert.equal(
      describeEntry(
        entry("work_order.charge_adjusted", {
          order_number: "1001",
          kind: "travel_time",
          changes: { quantity: { from: "1.50", to: "1.00" }, unit_price: { from: null, to: "650.00" } },
        }),
      ),
      "Justerade restid på order 1001: antal från 1,5 till 1, pris från inget till 650,00 kr",
    );
    assert.equal(
      describeEntry(
        entry("work_order.price_adjusted", { order_number: "1001", article_number: "20-1001", from: "450.00", to: "400.00", own_price: true }),
      ),
      "Ändrade priset på 20-1001 på order 1001 från 450,00 kr till 400,00 kr",
    );
    assert.equal(
      describeEntry(
        entry("work_order.price_adjusted", { order_number: "1001", article_number: "20-1001", from: "400.00", to: "450.00", own_price: false }),
      ),
      "Ändrade priset på 20-1001 på order 1001 från 400,00 kr till 450,00 kr (listpriset)",
    );
    assert.equal(
      describeEntry(entry("work_order.text_adjusted", { order_number: "1001", from: "a", to: "b" })),
      "Ändrade texten till kunden på order 1001",
    );
    assert.equal(
      describeEntry(entry("work_order.invoiced", { order_number: "1001", billed_hours: "1.25", total_amount: "5030.63" })),
      "Markerade order 1001 som fakturerad (1,25 h, 5030,63 kr inkl. moms)",
    );
  });

  it("describes changed prices, customers and machines", () => {
    assert.equal(
      describeEntry(
        entry("prices.changed", {
          changes: { hourly_rate: { from: "895.00", to: "950.00" }, callout_fee: { from: null, to: "450.00" } },
        }),
      ),
      "Ändrade företagets priser: timpris från 895,00 kr till 950,00 kr, framkörning från inget till 450,00 kr",
    );
    assert.equal(
      describeEntry(
        entry("customer.updated", {
          name: "Åkeri AB",
          changes: { parts_discount_percent: { from: "0.00", to: "10.00" }, terms: { from: null, to: "30 dagar netto" } },
        }),
      ),
      'Ändrade kunden Åkeri AB: rabatt på artiklar från 0 % till 10 %, villkor från inget till "30 dagar netto"',
    );
    assert.equal(
      describeEntry(entry("machine.updated", { machine_number: "MK-0877", changes: { customer_id: { from: "a", to: "b" } } })),
      "Ändrade maskinen MK-0877: bytte ägare",
    );
    assert.equal(describeEntry(entry("customer.archived", { name: "Åkeri AB" })), "Arkiverade kunden Åkeri AB");
    assert.equal(describeEntry(entry("machine.restored", { machine_number: "MK-0877" })), "Återställde maskinen MK-0877");
  });

  it("shows the sign of a count difference", () => {
    assert.match(
      describeEntry(entry("reconciliation.approved", { counted: 9, expected: 7, difference: 2 })),
      /^Godkände en räkning: 9 räknade mot 7 i systemet \(\+2\)$/,
    );
    assert.match(
      describeEntry(entry("reconciliation.rejected", { counted: 5, expected: 7, difference: -2 })),
      /^Avslog .*\(-2\)$/,
    );
  });

  it("writes decimal counts, stored as text, with a decimal comma and sign", () => {
    assert.equal(
      describeEntry(entry("reconciliation.approved", { counted: "12.5", expected: "12", difference: "0.5" })),
      "Godkände en räkning: 12,5 räknade mot 12 i systemet (+0,5)",
    );
    assert.match(
      describeEntry(entry("reconciliation.approved", { counted: "0", expected: "0", difference: "0" })),
      /\(0\)$/,
    );
  });

  it("describes batches, serial numbers and best-before corrections", () => {
    assert.equal(
      describeEntry(entry("reconciliation.approved", { lot: "OL20-2604", counted: "0", expected: "1", difference: "-1" })),
      "Godkände en räkning av OL20-2604: 0 räknade mot 1 i systemet (-1)",
    );
    assert.equal(
      describeEntry(entry("part.tracking_changed", { article_number: "20-1001", from: "none", to: "batch", tracks_best_before: true })),
      "Ändrade spårningen på 20-1001 från ingen spårning till batchnummer, med bäst före-datum",
    );
    assert.equal(
      describeEntry(entry("stock_lot.changed", { article_number: "20-1001", lot: "DOT4-2611", best_before_from: null, best_before_to: "2027-01-14" })),
      "Rättade bäst före för DOT4-2611 (20-1001) från inget till 2027-01-14",
    );
  });

  it("describes the Pyramid settings, imports and exports, and what an import changed", () => {
    assert.equal(
      describeEntry(entry("integration.settings_changed", { changed: ["file_format"], export_invoices_from: { from: null, to: "2026-12-07" } })),
      "Ändrade inställningarna för Pyramid, fakturerade order exporteras från 2026-12-07",
    );
    assert.equal(
      describeEntry(entry("integration.imported", { entity: "customers", file_name: "kunder.csv", created: 2, updated: 1, linked: 0 })),
      "Importerade kunder från Pyramid (kunder.csv): 2 nya, 1 ändrade, 0 kopplade",
    );
    assert.equal(
      describeEntry(entry("integration.exported", { entity: "invoices", file_name: "fakturaunderlag.csv", orders: 3 })),
      "Exporterade 3 fakturaunderlag till Pyramid (fakturaunderlag.csv)",
    );
    assert.equal(
      describeEntry(entry("integration.exported", { entity: "parts", file_name: "artiklar.xml", records: 120 })),
      "Exporterade 120 artiklar till Pyramid (artiklar.xml)",
    );
    assert.equal(
      describeEntry(entry("part.price_changed", { article_number: "10-4410", price: "sales", from: "1450.00", to: "1495.00", import_run_id: "r" })),
      "Ändrade försäljningspriset på 10-4410 från 1450,00 kr till 1495,00 kr (import från Pyramid)",
    );
    assert.equal(
      describeEntry(entry("customer.updated", { name: "Berg AB", changes: { customer_number: { from: null, to: "K1" } }, import_run_id: "r" })),
      'Ändrade kunden Berg AB: kundnummer från inget till "K1" (import från Pyramid)',
    );
  });

  it("describes an approved assistant proposal", () => {
    assert.equal(
      describeEntry(entry("assistant.proposal_executed", { kind: "work_order", title: "Skapa arbetsorder" })),
      "Godkände assistentens förslag: Skapa arbetsorder",
    );
  });

  it("describes every action the filters offer", () => {
    for (const group of AUDIT_FILTERS) {
      for (const action of group.actions) {
        assert.notEqual(describeEntry(entry(action, {})), action, action);
      }
    }
  });

  it("falls back to the action name for an unknown action", () => {
    assert.equal(describeEntry(entry("something.new", {})), "something.new");
  });
});

describe("describeActor", () => {
  it("is the e-mail, a server command, or the system", () => {
    assert.equal(describeActor(entry("user.created", {})), "chef@firma.se");
    assert.equal(describeActor(entry("user.created", { via: "kommandorad" }, null)), "Kommandorad på servern");
    assert.equal(describeActor(entry("user.created", { via: "demodata" }, null)), "Demodataskriptet");
    assert.equal(describeActor(entry("session.reuse_detected", {}, null)), "Systemet");
  });
});

describe("auditLogPath", () => {
  it("asks for one page, optionally filtered and older than a time", () => {
    assert.equal(auditLogPath(null, null), "/audit-log?limit=50");
    assert.equal(
      auditLogPath(["part.price_changed"], "2026-12-05T12:00:00Z"),
      "/audit-log?limit=50&action=part.price_changed&before=2026-12-05T12%3A00%3A00Z",
    );
    assert.equal(
      auditLogPath(["user.password_reset", "user.password_changed"], null),
      "/audit-log?limit=50&action=user.password_reset&action=user.password_changed",
    );
  });
});

describe("swedishNumber", () => {
  it("uses a decimal comma and a dash for nothing", () => {
    assert.equal(swedishNumber("895.00"), "895,00");
    assert.equal(swedishNumber(null), "–");
  });
});
