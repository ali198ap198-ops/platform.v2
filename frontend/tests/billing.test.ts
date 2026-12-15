// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  basisGroups,
  basisText,
  chargeChange,
  decimalInput,
  formatPercent,
  laborChange,
  lineText,
  moneyInput,
  parseHours,
  parseMoney,
  parsePercent,
  partPriceChange,
  pricesForm,
  pricesPayload,
  workDoneText,
} from "../src/office/billingLogic.ts";
import type { InvoiceBasis, InvoiceBasisLine, Prices } from "../src/shared/jobTypes";

// formatMoney writes amounts the Swedish way ("1 118,75 kr", "450 kr"),
// with no-break spaces between thousands; compared with ordinary spaces.
const plain = (text: string) => text.replace(/[  ]/g, " ");

function line(overrides: Partial<InvoiceBasisLine>): InvoiceBasisLine {
  return {
    kind: "part",
    ref_id: "p1",
    article_number: null,
    description: "Rad",
    quantity: 1,
    unit: "st",
    unit_price: "100.00",
    discount_percent: "0.00",
    amount: "100.00",
    price_adjusted: false,
    ...overrides,
  };
}

describe("parseMoney, parsePercent, parseHours", () => {
  it("reads Swedish and English decimals, and returns two decimals", () => {
    assert.deepEqual(parseMoney("1 450,5"), { value: "1450.50" });
    assert.deepEqual(parseMoney("895 kr"), { value: "895.00" });
    assert.deepEqual(parseMoney("1450.25"), { value: "1450.25" });
    assert.deepEqual(parsePercent("12,5 %"), { value: "12.50" });
    assert.deepEqual(parseHours("1,75 h"), { value: "1.75" });
  });

  it("treats an empty field as no value", () => {
    assert.deepEqual(parseMoney("  "), { value: null });
    assert.deepEqual(parsePercent(""), { value: null });
  });

  it("explains what is wrong", () => {
    assert.ok("problem" in parseMoney("12,345"));
    assert.ok("problem" in parseMoney("-5"));
    assert.ok("problem" in parseMoney("abc"));
    assert.deepEqual(parseMoney("100000000"), { problem: "Beloppet är för stort." });
    assert.deepEqual(parsePercent("101"), { problem: "Högst 100 %." });
    assert.deepEqual(parseHours("10000"), { problem: "Högst 9999 timmar." });
  });
});

describe("formatting for inputs and text", () => {
  it("writes percentages and amounts as typed", () => {
    assert.equal(formatPercent("25.00"), "25 %");
    assert.equal(formatPercent("12.50"), "12,5 %");
    assert.equal(moneyInput("895.00"), "895");
    assert.equal(moneyInput("1450.50"), "1450,50");
    assert.equal(moneyInput(null), "");
    assert.equal(decimalInput("1.50"), "1,5");
    assert.equal(decimalInput(2), "2");
    assert.equal(decimalInput(null), "");
  });

  it("describes a row, with its discount or the missing price", () => {
    assert.equal(
      plain(lineText(line({ description: "Bromsbelägg", article_number: "20-1001", quantity: 2, unit_price: "450.00", discount_percent: "10.00", amount: "810.00" }))),
      "Bromsbelägg (20-1001) 2 st à 450 kr, rabatt 10 % = 810 kr",
    );
    assert.equal(
      lineText(line({ kind: "callout", ref_id: "c1", description: "Framkörning", unit_price: null, amount: null })),
      "Framkörning 1 st – pris saknas",
    );
  });
});

describe("basisText", () => {
  it("lists the customer, every row, net, VAT and the total", () => {
    const basis: InvoiceBasis = {
      frozen: false,
      created_at: null,
      created_by: null,
      billed_to: null,
      lines: [
        line({ kind: "labor", ref_id: null, description: "Arbete", quantity: 1.25, unit: "h", unit_price: "895.00", amount: "1118.75" }),
        line({ description: "Olja", quantity: 4.5, unit: "l", unit_price: "100.00", discount_percent: "10.00", amount: "405.00" }),
      ],
      hourly_rate: "895.00",
      rate_source: "company",
      parts_discount_percent: "10.00",
      vat_percent: "25.00",
      net_amount: "1523.75",
      vat_amount: "380.94",
      total_amount: "1904.69",
      unpriced: 0,
    };
    const text = plain(
      basisText({
        orderNumber: "1001",
        customer: { name: "Åkeri AB", org_number: "556677-8899", terms: "30 dagar netto" },
        machine: "MK-0877 Scania R450",
        workText: "Bytt olja.",
        basis,
      }),
    );
    assert.equal(
      text,
      [
        "Arbetsorder 1001",
        "Kund: Åkeri AB (556677-8899)",
        "Villkor: 30 dagar netto",
        "Maskin: MK-0877 Scania R450",
        "Utfört arbete: Bytt olja.",
        "Arbete 1,25 h à 895 kr = 1 118,75 kr",
        "Material: 405 kr",
        "  Olja 4,5 l à 100 kr, rabatt 10 % = 405 kr",
        "Summa exkl. moms: 1 523,75 kr",
        "Moms 25 %: 380,94 kr",
        "Att betala: 1 904,69 kr",
      ].join("\n"),
    );
  });
});

describe("basisText with the order's facts", () => {
  it("adds the customer number, the order, and when and by whom", () => {
    const basis: InvoiceBasis = {
      frozen: true, created_at: null, created_by: null, billed_to: null,
      lines: [line({ kind: "labor", ref_id: null, description: "Arbete", quantity: 1, unit: "h", unit_price: "895.00", amount: "895.00" })],
      hourly_rate: "895.00", rate_source: "frozen", parts_discount_percent: "0.00", vat_percent: "25.00",
      net_amount: "895.00", vat_amount: "223.75", total_amount: "1118.75", unpriced: 0,
    };
    const text = plain(basisText({
      orderNumber: "1006",
      customer: { name: "Lindqvist Lantbruk", org_number: null, terms: null },
      machine: "MK-1310 John Deere 6155R",
      workText: "Bytt olja.",
      basis,
      facts: {
        customer_number: "10112", order_text: "Oljebyte motor.", work_from: "2026-12-12", work_to: "2026-12-14",
        technicians: ["Patrik", "Sara"], machine_number: "MK-1310", registration_number: null,
      },
    }));
    assert.deepEqual(text.split("\n").slice(0, 6), [
      "Arbetsorder 1006",
      "Kund: Lindqvist Lantbruk, kundnr 10112",
      "Maskin: MK-1310 John Deere 6155R",
      "Beställning: Oljebyte motor.",
      "Utfört: 2026-12-12 – 2026-12-14 av Patrik och Sara",
      "Utfört arbete: Bytt olja.",
    ]);
  });

  it("puts the customer's reference right under the customer", () => {
    const basis: InvoiceBasis = {
      frozen: false, created_at: null, created_by: null, billed_to: null, lines: [],
      hourly_rate: "895.00", rate_source: "company", parts_discount_percent: "0.00", vat_percent: "25.00",
      net_amount: "0", vat_amount: "0", total_amount: "0", unpriced: 0,
    };
    const facts = {
      customer_number: null, customer_reference: " Eva Ek, best 4471 ", order_text: null, work_from: null, work_to: null,
      technicians: [], machine_number: null, registration_number: null,
    };
    const text = plain(basisText({ orderNumber: "1007", customer: { name: "Ekholms Åkeri", org_number: null, terms: null }, machine: "–", workText: null, basis, facts }));
    assert.deepEqual(text.split("\n").slice(0, 3), ["Arbetsorder 1007", "Kund: Ekholms Åkeri", "Er referens: Eva Ek, best 4471"]);
  });

  it("says what is known of when and by whom", () => {
    assert.equal(workDoneText({ work_from: "2026-12-14", work_to: "2026-12-14", technicians: ["Patrik"] }), "2026-12-14 av Patrik");
    assert.equal(workDoneText({ work_from: null, work_to: null, technicians: ["A", "B", "C"] }), "av A, B och C");
    assert.equal(workDoneText({ work_from: "2026-12-14", work_to: null, technicians: [] }), "2026-12-14");
    assert.equal(workDoneText({ work_from: null, work_to: null, technicians: [] }), null);
  });
});

describe("the office's changes to a line", () => {
  it("sends only the hours or the rate that changed", () => {
    const job = { billed_hours: "1.25", hourly_rate: null };
    assert.deepEqual(laborChange(job, "1,25", ""), { body: null });
    assert.deepEqual(laborChange(job, "1,5", ""), { body: { billed_hours: "1.50" } });
    assert.deepEqual(laborChange(job, "1.25", "950"), { body: { hourly_rate: "950.00" } });
    // Emptying the order's rate goes back to the customer's or the company's.
    assert.deepEqual(laborChange({ billed_hours: "1.25", hourly_rate: "950.00" }, "1,25", ""), {
      body: { hourly_rate: null },
    });
    assert.ok("problem" in laborChange(job, "", ""));
    assert.ok("problem" in laborChange(job, "1", "nio"));
  });

  it("checks a travel row's quantity by its kind and sends its own price", () => {
    const travel = { kind: "travel_time" as const, quantity: "1.50", unit_price: "895.00", price_adjusted: false };
    assert.deepEqual(chargeChange(travel, "1,5", ""), { body: null });
    assert.deepEqual(chargeChange(travel, "1", ""), { body: { quantity: 1 } });
    assert.deepEqual(chargeChange(travel, "1,5", "650"), { body: { unit_price: "650.00" } });
    assert.ok("problem" in chargeChange(travel, "1,1", ""), "quarter hours only");
    const priced = { kind: "callout" as const, quantity: "1", unit_price: "450.00", price_adjusted: true };
    assert.deepEqual(chargeChange(priced, "1", "450"), { body: null });
    assert.deepEqual(chargeChange(priced, "1", ""), { body: { unit_price: null } });
  });

  it("sets a part's price on the order or goes back to the list price", () => {
    assert.deepEqual(partPriceChange({ unit_price: "450.00", price_adjusted: false }, ""), { body: null });
    assert.deepEqual(partPriceChange({ unit_price: "450.00", price_adjusted: false }, "400"), {
      body: { unit_price: "400.00" },
    });
    assert.deepEqual(partPriceChange({ unit_price: "400.00", price_adjusted: true }, ""), { body: { unit_price: null } });
    assert.ok("problem" in partPriceChange({ unit_price: "400.00", price_adjusted: true }, "4,005"));
  });
});

describe("prices", () => {
  const prices: Prices = {
    hourly_rate: "895.00",
    travel_rate: null,
    callout_fee: "450.00",
    mileage_rate: null,
    vat_percent: "25.00",
    configured: true,
    updated_at: null,
    updated_by: null,
  };

  it("fills the form and sends every price, empty ones as null", () => {
    const form = pricesForm(prices);
    assert.deepEqual(form, { hourly_rate: "895", travel_rate: "", callout_fee: "450", mileage_rate: "", vat_percent: "25" });
    assert.deepEqual(pricesPayload({ ...form, mileage_rate: "25,5" }), {
      body: { hourly_rate: "895.00", travel_rate: null, callout_fee: "450.00", mileage_rate: "25.50", vat_percent: "25.00" },
    });
  });

  it("requires the hourly rate and VAT", () => {
    const form = pricesForm(prices);
    assert.deepEqual(pricesPayload({ ...form, hourly_rate: "" }), { problem: "Timpris måste anges." });
    assert.deepEqual(pricesPayload({ ...form, vat_percent: "" }), { problem: "Moms måste anges." });
    assert.deepEqual(pricesPayload({ ...form, vat_percent: "120" }), { problem: "Moms: Högst 100 %." });
  });
});

describe("basisGroups", () => {
  it("puts the work, travel and material under their own category, with subtotals", () => {
    const groups = basisGroups([
      line({ kind: "part", ref_id: "p1", description: "Olja", amount: "0.10" }),
      line({ kind: "mileage", ref_id: "c1", description: "Milersättning", amount: "312.00" }),
      line({ kind: "labor", ref_id: null, description: "Arbete", amount: "950.00" }),
      line({ kind: "part", ref_id: "p2", description: "Filter", amount: "0.20" }),
      line({ kind: "callout", ref_id: "c2", description: "Framkörning", amount: "495.00" }),
      line({ kind: "part", ref_id: "p3", description: "Okänd", unit_price: null, amount: null }),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.title, group.lines.map((row) => row.description), group.subtotal, group.unpriced]),
      [
        ["Arbete", ["Arbete"], "950.00", 0],
        ["Resor", ["Milersättning", "Framkörning"], "807.00", 0],
        ["Material", ["Olja", "Filter", "Okänd"], "0.30", 1],
      ],
    );
  });

  it("leaves out a category with no rows", () => {
    const groups = basisGroups([line({ kind: "labor", ref_id: null, description: "Arbete" })]);
    assert.deepEqual(groups.map((group) => group.category), ["labor"]);
  });
});
