// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  changeText,
  checkStillValid,
  cleanMapping,
  exampleValue,
  guessedFromValues,
  mappingProblems,
  problemText,
  recognisedText,
  resultDetails,
  resultSummary,
  templateCsv,
  type FileDescription,
  type SetupResult,
} from "../src/setup/setupImport.ts";

const result = (extra: Partial<SetupResult>): SetupResult => ({
  entity: "parts", rows: 0, created: 0, updated: 0, unchanged: 0, errors: 0, problems: [], examples: [],
  new_customers: [], opening_balances: 0, balances_kept: 0, saved: false, ...extra,
});

describe("Lägg upp lagret", () => {
  it("says what is missing before the file can be checked", () => {
    assert.deepEqual(mappingProblems("parts", {}), ["Välj vilken kolumn som är artikelnummer."]);
    assert.deepEqual(mappingProblems("parts", { article_number: "Artnr", name: "Artnr" }), [
      "Kolumnen Artnr är vald för både Artikelnummer och Benämning.",
    ]);
    assert.deepEqual(mappingProblems("machines", { registration_number: "Regnr" }), [
      "Välj vilken kolumn som är modell eller fabrikat.",
      "Välj vilken kolumn som är ägaren.",
    ]);
    assert.deepEqual(mappingProblems("machines", { make: "Fabrikat", customer_name: "Kund" }), []);
  });

  it("sends only the list's own fields", () => {
    assert.deepEqual(cleanMapping("customers", { name: "Namn", article_number: "X", email: "" }), {
      customer_number: null, name: "Namn", org_number: null, address: null, postal_code: null, city: null,
      phone: null, email: null, hourly_rate: null, parts_discount_percent: null, terms: null,
    });
  });

  it("shows the first value of a column", () => {
    const description = {
      headers: ["Artnr", "Pris"], sample: [["A1", null], ["A2", "12,50"]],
    } as unknown as FileDescription;
    assert.equal(exampleValue(description, "Pris"), "12,50");
    assert.equal(exampleValue(description, null), "");
  });

  it("says what it recognised and which columns it guessed from their values", () => {
    const description = {
      headers: ["Kundkod", "Namn", "A"], sample: [], source: "pyramid", entity: "customers",
      suggestions: { customers: { customer_number: "Kundkod", name: "Namn", email: "A" }, parts: {}, machines: {} },
      guessed: { customers: ["email"], parts: [], machines: [] },
    } as unknown as FileDescription;
    assert.equal(
      recognisedText(description, "customers"),
      "Filen känns igen som en export från Pyramid. 3 kolumner är redan valda, kolla dem och gå vidare.",
    );
    assert.equal(recognisedText(description, "parts"), "");
    assert.equal(
      recognisedText({ ...description, source: null }, "customers"),
      "3 kolumner är redan valda utifrån rubrikerna och innehållet. Kolla dem och gå vidare.",
    );
    const mapping = { customer_number: "Kundkod", name: "Namn", email: "A" };
    assert.ok(guessedFromValues(description, "customers", "email", mapping));
    assert.ok(!guessedFromValues(description, "customers", "name", mapping));
    // Once the user picks another column it is no longer the guess.
    assert.ok(!guessedFromValues(description, "customers", "email", { ...mapping, email: "Namn" }));
  });

  it("sums up a check in Swedish", () => {
    assert.equal(resultSummary(result({ created: 12, updated: 1, unchanged: 40 })), "12 nya artiklar, 1 ändras, 40 är redan som i filen.");
    assert.equal(resultSummary(result({ entity: "customers", created: 1 })), "1 ny kund.");
    assert.equal(resultSummary(result({})), "Filen har inga rader att lägga in.");
    assert.deepEqual(resultDetails(result({ opening_balances: 2, balances_kept: 1 })), [
      "2 nya artiklar får startsaldo på huvudlagret.",
      "1 artikel finns redan och behåller sitt saldo. Gör en inventering om saldot ska ändras.",
    ]);
    assert.deepEqual(resultDetails(result({ entity: "machines", new_customers: ["Lindqvist Gräv"] })), [
      "Ny kund läggs till som ägare: Lindqvist Gräv.",
    ]);
  });

  it("explains every error with row, field and column", () => {
    assert.equal(
      problemText("parts", { code: "invalid_number", row: 4, field: "unit_price", column: "Utpris", value: "tolv" }),
      "Rad 4, Pris (utpris) (kolumn Utpris): är inget tal: tolv.",
    );
    assert.equal(problemText("machines", { code: "invalid_year", row: 5, field: "year", column: "Årsmodell", value: "2019.5" }),
      "Rad 5, Årsmodell: är ingen årsmodell (ett år mellan 1900 och 2100): 2019.5.");
  });

  it("describes a change", () => {
    assert.equal(changeText("parts", {
      row: 3, action: "updated", key: "BR-1", name: "Bromsskiva",
      fields: { unit_price: { from: "100.00", to: "120.00" }, min_level: { from: null, to: "2" } },
    }), "Pris (utpris): 100 → 120, Beställningspunkt: 2");
    assert.equal(changeText("parts", {
      row: 4, action: "created", key: "SL-1", name: "Slang",
      fields: { article_number: { from: null, to: "SL-1" }, name: { from: null, to: "Slang" }, unit: { from: null, to: "m" },
        unit_price: { from: null, to: "1290.00" }, quantity: { from: null, to: "35.50" }, whole_units: { from: null, to: false } },
    }), "Enhet: m, Pris (utpris): 1\u00a0290, Saldo: 35,5");
  });

  it("knows when a check no longer describes the save", () => {
    const file = {} as File;
    const checked = { file, entity: "parts" as const, mapping: { article_number: "A" } };
    assert.equal(checkStillValid(checked, file, "parts", { article_number: "A", name: null }), true);
    assert.equal(checkStillValid(checked, file, "parts", { article_number: "B" }), false);
    assert.equal(checkStillValid(checked, file, "customers", { article_number: "A" }), false);
    assert.equal(checkStillValid(checked, {} as File, "parts", { article_number: "A" }), false);
  });

  it("offers templates that Excel opens with Swedish letters", () => {
    const csv = templateCsv("customers");
    assert.ok(csv.startsWith("\ufeffKundnr;Namn;"));
    assert.ok(csv.includes("Ekholms Åkeri AB"));
  });
});
