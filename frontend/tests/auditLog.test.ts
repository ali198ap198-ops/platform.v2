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
} from "../src/audit/auditLog.ts";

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
