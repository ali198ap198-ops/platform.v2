import { useState, type FormEvent } from "react";
import {
  customerPayload,
  machinePayload,
  type CustomerForm,
  type MachineForm,
} from "./registryLogic";
import type { Customer } from "../shared/jobTypes";

// The forms for a customer and a machine card, used on both pages.

export function CustomerFields({
  title,
  initial,
  busy,
  submitLabel,
  resetAfterSave = false,
  onSubmit,
  onCancel,
}: {
  title: string;
  initial: CustomerForm;
  busy: boolean;
  submitLabel: string;
  resetAfterSave?: boolean;
  onSubmit: (body: Record<string, string | null>) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState("");
  const set = (field: keyof CustomerForm) => (event: { target: { value: string } }) =>
    setForm({ ...form, [field]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = customerPayload(form);
    if ("problem" in parsed) {
      setProblem(parsed.problem);
      return;
    }
    setProblem("");
    if ((await onSubmit(parsed.body)) && resetAfterSave) setForm(initial);
  }

  return (
    <form className="job-form" onSubmit={(event) => void submit(event)}>
      <h2>{title}</h2>
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>Namn</span>
          <input required maxLength={255} value={form.name} onChange={set("name")} />
        </label>
        <label className="job-field">
          <span>Kundnummer i Pyramid</span>
          <input maxLength={50} value={form.customer_number} onChange={set("customer_number")} />
        </label>
      </div>
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>Telefon</span>
          <input type="tel" maxLength={50} value={form.phone} onChange={set("phone")} />
        </label>
        <label className="job-field grow">
          <span>E-post</span>
          <input type="email" value={form.email} onChange={set("email")} />
        </label>
      </div>
      <label className="job-field">
        <span>Adress</span>
        <input maxLength={255} value={form.address} onChange={set("address")} />
      </label>
      <label className="job-field">
        <span>Organisationsnummer</span>
        <input maxLength={20} value={form.org_number} onChange={set("org_number")} placeholder="556677-8899" />
      </label>
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>Eget timpris (kr/h)</span>
          <input inputMode="decimal" value={form.hourly_rate} onChange={set("hourly_rate")} placeholder="Tomt: företagets" />
        </label>
        <label className="job-field grow">
          <span>Rabatt på artiklar (%)</span>
          <input inputMode="decimal" value={form.parts_discount_percent} onChange={set("parts_discount_percent")} placeholder="0" />
        </label>
      </div>
      <label className="job-field">
        <span>Avtalsvillkor</span>
        <textarea
          rows={2}
          maxLength={2000}
          value={form.terms}
          onChange={set("terms")}
          placeholder="T.ex. 30 dagar netto, serviceavtal med fast pris på 500-timmarsservice."
        />
      </label>
      {problem && <p className="job-note warn">{problem}</p>}
      <div className="job-row">
        <button type="submit" className="button primary" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="button ghost" onClick={onCancel}>
            Avbryt
          </button>
        )}
      </div>
    </form>
  );
}

export function MachineFields({
  title,
  initial,
  customers,
  busy,
  submitLabel,
  resetAfterSave = false,
  onSubmit,
  onCancel,
}: {
  title: string;
  initial: MachineForm;
  // The owners to choose from: active customers.
  customers: Customer[];
  busy: boolean;
  submitLabel: string;
  resetAfterSave?: boolean;
  onSubmit: (body: Record<string, string | number | null>) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState("");
  const set = (field: keyof MachineForm) => (event: { target: { value: string } }) =>
    setForm({ ...form, [field]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = machinePayload(form);
    if ("problem" in parsed) {
      setProblem(parsed.problem);
      return;
    }
    setProblem("");
    if ((await onSubmit(parsed.body)) && resetAfterSave) setForm(initial);
  }

  return (
    <form className="job-form" onSubmit={(event) => void submit(event)}>
      <h2>{title}</h2>
      <label className="job-field">
        <span>Ägare</span>
        <select required value={form.customer_id} onChange={set("customer_id")}>
          <option value="">Välj kund</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>MK-nummer</span>
          <input required maxLength={50} value={form.machine_number} onChange={set("machine_number")} placeholder="MK-1234" />
        </label>
        <label className="job-field grow">
          <span>Modell</span>
          <input required maxLength={255} value={form.model} onChange={set("model")} />
        </label>
      </div>
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>Reg.nr</span>
          <input maxLength={30} value={form.registration_number} onChange={set("registration_number")} />
        </label>
        <label className="job-field grow">
          <span>Årsmodell</span>
          <input type="number" inputMode="numeric" min="1900" max="2100" value={form.year} onChange={set("year")} />
        </label>
      </div>
      <label className="job-field">
        <span>Anteckningar</span>
        <textarea rows={2} value={form.notes} onChange={set("notes")} />
      </label>
      {problem && <p className="job-note warn">{problem}</p>}
      <div className="job-row">
        <button type="submit" className="button primary" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="button ghost" onClick={onCancel}>
            Avbryt
          </button>
        )}
      </div>
    </form>
  );
}
