// Pure helpers for customers and machine cards (backend/app/workshop/
// registry_service.py), tested in tests/registry.test.ts.

import type { Customer, Job, Machine } from "../shared/jobTypes";
import { formatPercent, moneyInput, parseMoney, parsePercent } from "./billingLogic.ts";

export type CustomerForm = {
  name: string;
  customer_number: string;
  phone: string;
  address: string;
  email: string;
  org_number: string;
  hourly_rate: string;
  parts_discount_percent: string;
  terms: string;
};

export const EMPTY_CUSTOMER_FORM: CustomerForm = {
  name: "",
  customer_number: "",
  phone: "",
  address: "",
  email: "",
  org_number: "",
  hourly_rate: "",
  parts_discount_percent: "",
  terms: "",
};

export function customerForm(customer: Customer): CustomerForm {
  return {
    name: customer.name,
    customer_number: customer.customer_number ?? "",
    phone: customer.phone ?? "",
    address: customer.address ?? "",
    email: customer.email ?? "",
    org_number: customer.org_number ?? "",
    hourly_rate: moneyInput(customer.hourly_rate),
    parts_discount_percent: Number(customer.parts_discount_percent) ? moneyInput(customer.parts_discount_percent) : "",
    terms: customer.terms ?? "",
  };
}

// The backend checks the address with pydantic's EmailStr; this catches
// the usual typos before the form is sent.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The body for POST or PATCH /workshop/customers, or the problem. An
 * empty rate means the company's; an empty discount means none. */
export function customerPayload(form: CustomerForm): { body: Record<string, string | null> } | { problem: string } {
  const name = form.name.trim();
  if (!name) return { problem: "Kunden måste ha ett namn." };
  const email = form.email.trim();
  if (email && !EMAIL.test(email)) return { problem: "E-postadressen ser inte rätt ut." };
  const rate = parseMoney(form.hourly_rate);
  if ("problem" in rate) return { problem: `Timpris: ${rate.problem}` };
  const discount = parsePercent(form.parts_discount_percent);
  if ("problem" in discount) return { problem: `Rabatt: ${discount.problem}` };
  const text = (value: string) => value.trim() || null;
  return {
    body: {
      name,
      customer_number: text(form.customer_number),
      phone: text(form.phone),
      address: text(form.address),
      email: email || null,
      org_number: text(form.org_number),
      hourly_rate: rate.value,
      parts_discount_percent: discount.value ?? "0.00",
      terms: text(form.terms),
    },
  };
}

/** What the customer's own terms are, for the card: "Timpris 750 kr ·
 * 10 % rabatt på artiklar". Empty when the company's apply. */
export function customerTermsText(customer: Pick<Customer, "hourly_rate" | "parts_discount_percent">): string {
  const parts: string[] = [];
  if (customer.hourly_rate !== null) parts.push(`Timpris ${moneyInput(customer.hourly_rate)} kr`);
  const discount = Number(customer.parts_discount_percent);
  if (discount > 0) parts.push(`${formatPercent(customer.parts_discount_percent)} rabatt på artiklar`);
  return parts.join(" · ");
}

export type MachineForm = {
  machine_number: string;
  model: string;
  registration_number: string;
  year: string;
  customer_id: string;
  notes: string;
};

export const EMPTY_MACHINE_FORM: MachineForm = {
  machine_number: "",
  model: "",
  registration_number: "",
  year: "",
  customer_id: "",
  notes: "",
};

export function machineForm(machine: Machine): MachineForm {
  return {
    machine_number: machine.machine_number,
    model: machine.model,
    registration_number: machine.registration_number ?? "",
    year: machine.year === null ? "" : String(machine.year),
    customer_id: machine.customer_id,
    notes: machine.notes ?? "",
  };
}

/** The body for POST or PATCH /workshop/machines, or the problem. */
export function machinePayload(form: MachineForm): { body: Record<string, string | number | null> } | { problem: string } {
  const number = form.machine_number.trim();
  if (!number) return { problem: "Ange maskinens MK-nummer." };
  const model = form.model.trim();
  if (!model) return { problem: "Ange modellen." };
  if (!form.customer_id) return { problem: "Välj vem som äger maskinen." };
  const yearText = form.year.trim();
  let year: number | null = null;
  if (yearText) {
    year = Number(yearText);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) return { problem: "Årsmodellen ska vara ett år mellan 1900 och 2100." };
  }
  return {
    body: {
      machine_number: number,
      model,
      registration_number: form.registration_number.trim() || null,
      year,
      customer_id: form.customer_id,
      notes: form.notes.trim() || null,
    },
  };
}

/** Machines a new work order can be for: not archived, and the owner not
 * archived either. Sorted by MK number. `keep` stays in the list even so,
 * as the machine an order already has. */
export function activeMachines(machines: Machine[], customers: Customer[], keep: string | null = null): Machine[] {
  const archivedOwners = new Set(customers.filter((c) => c.archived_at).map((c) => c.id));
  return machines
    .filter((m) => m.id === keep || (!m.archived_at && !archivedOwners.has(m.customer_id)))
    .sort((a, b) => a.machine_number.localeCompare(b.machine_number, "sv"));
}

/** What a customer's row in the list says about them: how many active
 * machines, open jobs (not yet completed) and jobs waiting for invoicing. */
export type CustomerSummary = { machines: number; open: number; toInvoice: number };

export function customerSummaries(
  machines: Pick<Machine, "id" | "customer_id" | "archived_at">[],
  jobs: Pick<Job, "machine_id" | "status">[],
): Map<string, CustomerSummary> {
  const summaries = new Map<string, CustomerSummary>();
  const ownerOf = new Map<string, string>();
  const of = (customerId: string) => {
    let summary = summaries.get(customerId);
    if (!summary) {
      summary = { machines: 0, open: 0, toInvoice: 0 };
      summaries.set(customerId, summary);
    }
    return summary;
  };
  for (const machine of machines) {
    ownerOf.set(machine.id, machine.customer_id);
    if (!machine.archived_at) of(machine.customer_id).machines += 1;
  }
  for (const job of jobs) {
    const owner = job.machine_id ? ownerOf.get(job.machine_id) : undefined;
    if (!owner) continue;
    if (job.status === "completed") of(owner).toInvoice += 1;
    else if (job.status !== "invoiced") of(owner).open += 1;
  }
  return summaries;
}

/** "2 maskiner · 1 öppet jobb · 1 att fakturera" */
export function customerSummaryText(summary: CustomerSummary | undefined): string {
  const s = summary ?? { machines: 0, open: 0, toInvoice: 0 };
  const parts = [s.machines === 0 ? "Inga maskiner" : s.machines === 1 ? "1 maskin" : `${s.machines} maskiner`];
  if (s.open) parts.push(s.open === 1 ? "1 öppet jobb" : `${s.open} öppna jobb`);
  if (s.toInvoice) parts.push(`${s.toInvoice} att fakturera`);
  return parts.join(" · ");
}

/** The town of an address such as "Industrivägen 4, 745 37 Enköping". */
export function townOf(address: string | null): string {
  if (!address) return "";
  const last = address.split(",").pop()?.trim() ?? "";
  return last.replace(/^\d{3}\s?\d{2}\s+/, "");
}
