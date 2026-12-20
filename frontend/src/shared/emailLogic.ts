// Pure helpers for "Skicka med e-post" (shared/EmailDocument.tsx), tested
// in tests/email.test.ts.

export type EmailDocumentKind = "service_report" | "invoice_basis" | "job_sheet";

const TEXT: Record<EmailDocumentKind, string> = {
  service_report: "Servicerapport",
  invoice_basis: "Fakturaunderlag",
  job_sheet: "Arbetsorder",
};

export function emailDocumentText(kind: EmailDocumentKind): string {
  return TEXT[kind];
}

// Loose on purpose: the server checks each address properly.
const ADDRESS = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** The addresses in "a@b.se, c@d.se; e@f.se" (comma, semicolon, space or
 * new line between them), each once, or what is wrong. */
export function parseRecipients(text: string): { addresses: string[] } | { problem: string } {
  const parts = text
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return { problem: "Skriv minst en e-postadress." };
  const wrong = parts.find((part) => !ADDRESS.test(part));
  if (wrong) return { problem: `"${wrong}" ser inte ut som en e-postadress.` };
  const addresses = [...new Set(parts.map((part) => part.toLowerCase()))];
  if (addresses.length > 10) return { problem: "Högst 10 mottagare åt gången." };
  return { addresses };
}

/** The documents a user may send from an order, the likeliest first: the
 * invoice basis once the job is done (office), the job sheet before it is
 * (office), the service report (anyone who works on or plans jobs). */
export function emailOptions(input: {
  status: string;
  mayWork: boolean;
  isOffice: boolean;
  canInvoice: boolean;
  customerEmail: string;
  technicianEmail: string;
}): { kind: EmailDocumentKind; suggested: string }[] {
  const done = input.status === "completed" || input.status === "invoiced";
  const options: { kind: EmailDocumentKind; suggested: string }[] = [];
  if (input.canInvoice && done) options.push({ kind: "invoice_basis", suggested: input.customerEmail });
  if (input.isOffice && !done) options.push({ kind: "job_sheet", suggested: input.technicianEmail });
  if (input.mayWork) options.push({ kind: "service_report", suggested: input.customerEmail });
  return options;
}
