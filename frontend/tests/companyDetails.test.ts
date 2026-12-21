// Run with: npm test. The seller on customer documents (src/office/companyDetails.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMPANY_FIELDS, companyForm, companyPayload, type CompanyDetails } from "../src/office/companyDetails.ts";

const empty: CompanyDetails = {
  legal_name: null, org_number: null, vat_number: null, f_skatt: null, address: null,
  phone: null, email: null, bankgiro: null, payment_terms: null,
};

describe("företagsuppgifter", () => {
  it("round-trips and sends empty fields as null, never as made-up values", () => {
    const form = companyForm(empty);
    assert.equal(form.org_number, "");
    assert.deepEqual(companyPayload(form), empty);
    const filled = companyPayload({ ...form, org_number: " 559999-0001 ", f_skatt: "yes" });
    assert.equal(filled.org_number, "559999-0001");
    assert.equal(filled.f_skatt, true);
  });

  it("shows formats as examples, not real company facts", () => {
    for (const field of COMPANY_FIELDS) assert.ok(!/\d{6}-\d{4}/.test(field.example), field.key);
  });
});

describe("missing company details", () => {
  it("counts the empty fields and an unanswered F-skatt", async () => {
    const { missingCompanyFields, companyForm } = await import("../src/office/companyDetails.ts");
    const empty = companyForm({
      legal_name: null, org_number: null, vat_number: null, f_skatt: null, address: null,
      phone: null, email: null, bankgiro: null, payment_terms: null,
    });
    assert.equal(missingCompanyFields(empty), 9);
    assert.equal(missingCompanyFields({ ...empty, legal_name: " AB ", f_skatt: "yes" }), 7);
  });
});
