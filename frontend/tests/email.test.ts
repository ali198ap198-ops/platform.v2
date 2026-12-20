// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { emailDocumentText, emailOptions, parseRecipients } from "../src/shared/emailLogic.ts";

describe("e-mail recipients", () => {
  it("reads several addresses, each once", () => {
    assert.deepEqual(parseRecipients(" A@b.se, c@d.se;\na@B.se "), { addresses: ["a@b.se", "c@d.se"] });
  });

  it("says what is wrong", () => {
    assert.deepEqual(parseRecipients("  "), { problem: "Skriv minst en e-postadress." });
    assert.deepEqual(parseRecipients("a@b.se, kalle"), { problem: '"kalle" ser inte ut som en e-postadress.' });
    const many = Array.from({ length: 11 }, (_, index) => `p${index}@x.se`).join(",");
    assert.deepEqual(parseRecipients(many), { problem: "Högst 10 mottagare åt gången." });
  });

  it("names the documents in Swedish", () => {
    assert.equal(emailDocumentText("job_sheet"), "Arbetsorder");
  });
});

describe("what can be e-mailed from an order", () => {
  const base = { mayWork: true, customerEmail: "kund@x.se", technicianEmail: "tek@x.se" };
  it("the office: the job sheet before, the invoice basis after", () => {
    assert.deepEqual(
      emailOptions({ ...base, status: "open", isOffice: true, canInvoice: true }).map((o) => [o.kind, o.suggested]),
      [["job_sheet", "tek@x.se"], ["service_report", "kund@x.se"]],
    );
    assert.deepEqual(
      emailOptions({ ...base, status: "completed", isOffice: true, canInvoice: true }).map((o) => o.kind),
      ["invoice_basis", "service_report"],
    );
  });
  it("the technician: only the service report", () => {
    assert.deepEqual(
      emailOptions({ ...base, status: "completed", isOffice: false, canInvoice: false }).map((o) => o.kind),
      ["service_report"],
    );
  });
  it("a reader: nothing", () => {
    assert.deepEqual(emailOptions({ ...base, mayWork: false, status: "open", isOffice: false, canInvoice: false }), []);
  });
});
