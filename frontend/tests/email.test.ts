// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  emailDocumentText,
  emailOptions,
  hasRecipient,
  parseRecipients,
  recipientChoices,
  toggleRecipient,
} from "../src/shared/emailLogic.ts";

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

describe("choosing who gets the mail", () => {
  it("a tap adds the address, a second tap takes it away, typed ones stay", () => {
    assert.equal(toggleRecipient("", "kund@x.se"), "kund@x.se");
    assert.equal(toggleRecipient("egen@y.se", "kund@x.se"), "egen@y.se, kund@x.se");
    assert.equal(toggleRecipient("egen@y.se, Kund@X.se", "kund@x.se"), "egen@y.se");
    assert.ok(hasRecipient("a@b.se; KUND@x.se", "kund@x.se"));
    assert.ok(!hasRecipient("a@b.se", "kund@x.se"));
  });

  it("lists the customer, me and the technicians, each address once", () => {
    const choices = recipientChoices({
      customerName: "Ekholms Åkeri",
      customerEmail: "ekonomi@ekholm.se",
      people: [
        { id: "1", email: "patrik@demo.se", name: "Patrik" },
        { id: "2", email: "sara@demo.se", name: "Sara" },
        { id: "3", email: "EKONOMI@ekholm.se", name: "Ekonomi" },
      ],
      me: { id: "2", email: "sara@demo.se" },
    });
    assert.deepEqual(choices, [
      { label: "Kunden (Ekholms Åkeri)", email: "ekonomi@ekholm.se" },
      { label: "Mig själv", email: "sara@demo.se" },
      { label: "Patrik", email: "patrik@demo.se" },
    ]);
  });

  it("leaves out a customer without e-mail", () => {
    assert.deepEqual(recipientChoices({ customerName: "X", customerEmail: "", people: [], me: null }), []);
  });
});
