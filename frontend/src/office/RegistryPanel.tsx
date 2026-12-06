import { useState, type FormEvent } from "react";
import { Archive, ArchiveRestore, Pencil, Plus } from "lucide-react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest } from "../shared/types";
import {
  EMPTY_CUSTOMER_FORM,
  EMPTY_MACHINE_FORM,
  customerForm,
  customerPayload,
  customerTermsText,
  machineForm,
  machinePayload,
  type CustomerForm,
  type MachineForm,
} from "./registryLogic";
import type { Customer, Machine } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  // Adds, edits and archives customers and machines.
  canEdit: boolean;
  // Creates work orders: the machine's "Arbetsorder" button.
  canPlan: boolean;
  customers: Customer[];
  machines: Machine[];
  onChanged: () => void;
  onNewJob: (machineId: string) => void;
};

// What is open for editing: a customer or a machine, by id.
type Editing = { kind: "customer" | "machine"; id: string } | null;

// Customers and their machine cards. An archived customer or machine gets
// no new work orders; its history stays, and it can be restored.
function RegistryPanel({ apiRequest, canEdit, canPlan, customers, machines, onChanged, onNewJob }: Props) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [showArchived, setShowArchived] = useState(false);

  // True when the change went through.
  async function send(path: string, method: string, body: unknown, success: string): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      setNotice(success);
      onChanged();
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const archivedCount =
    customers.filter((c) => c.archived_at).length + machines.filter((m) => m.archived_at).length;
  const visibleCustomers = customers
    .filter((c) => showArchived || !c.archived_at)
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const activeCustomers = customers
    .filter((c) => !c.archived_at)
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const isEditing = (kind: "customer" | "machine", id: string) => editing?.kind === kind && editing.id === id;

  return (
    <>
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      {archivedCount > 0 && (
        <label className="job-check">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Visa arkiverade ({archivedCount})
        </label>
      )}
      <ul className="registry">
        {visibleCustomers.map((c) => {
          const archived = Boolean(c.archived_at);
          const terms = customerTermsText(c);
          return (
            <li key={c.id} className={`job-card${archived ? " archived" : ""}`}>
              {isEditing("customer", c.id) ? (
                <CustomerFields
                  title={`Ändra ${c.name}`}
                  initial={customerForm(c)}
                  busy={busy}
                  submitLabel="Spara ändringar"
                  onSubmit={(body) =>
                    send(`/workshop/customers/${c.id}`, "PATCH", body, `${String(body.name)} är sparad.`).then((ok) => {
                      if (ok) setEditing(null);
                      return ok;
                    })
                  }
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <div className="job-row spread top">
                  <div className="registry-main">
                    <strong>
                      {c.name}
                      {c.customer_number && <span className="job-muted"> · Kundnr {c.customer_number}</span>}
                      {archived && <span className="archived-tag">Arkiverad</span>}
                    </strong>
                    <span className="job-muted">
                      {[c.phone, c.address, c.email, c.org_number && `Org.nr ${c.org_number}`].filter(Boolean).join(" · ") ||
                        "Inga kontaktuppgifter"}
                    </span>
                    {terms && <span className="job-muted">{terms}</span>}
                    {c.terms && <span className="job-muted">Villkor: {c.terms}</span>}
                  </div>
                  {canEdit && (
                    <span className="job-row">
                      {!archived && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Ändra ${c.name}`}
                          disabled={busy}
                          onClick={() => setEditing({ kind: "customer", id: c.id })}
                        >
                          <Pencil size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={archived ? `Återställ ${c.name}` : `Arkivera ${c.name}`}
                        title={archived ? "Återställ" : "Arkivera"}
                        disabled={busy}
                        onClick={() =>
                          void send(
                            `/workshop/customers/${c.id}/${archived ? "restore" : "archive"}`,
                            "POST",
                            undefined,
                            archived
                              ? `${c.name} är återställd.`
                              : `${c.name} är arkiverad. Kunden får inga nya maskiner eller order; historiken finns kvar.`,
                          )
                        }
                      >
                        {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                      </button>
                    </span>
                  )}
                </div>
              )}
              <ul className="machine-list">
                {machines
                  .filter((m) => m.customer_id === c.id && (showArchived || !m.archived_at))
                  .sort((a, b) => a.machine_number.localeCompare(b.machine_number, "sv"))
                  .map((m) => {
                    const machineArchived = Boolean(m.archived_at);
                    if (isEditing("machine", m.id)) {
                      return (
                        <li key={m.id} className="editing">
                          <MachineFields
                            title={`Ändra ${m.machine_number}`}
                            initial={machineForm(m)}
                            customers={activeCustomers.some((a) => a.id === c.id) ? activeCustomers : [c, ...activeCustomers]}
                            busy={busy}
                            submitLabel="Spara ändringar"
                            onSubmit={(body) =>
                              send(`/workshop/machines/${m.id}`, "PATCH", body, `${String(body.machine_number)} är sparad.`).then(
                                (ok) => {
                                  if (ok) setEditing(null);
                                  return ok;
                                },
                              )
                            }
                            onCancel={() => setEditing(null)}
                          />
                        </li>
                      );
                    }
                    return (
                      <li key={m.id} className={machineArchived ? "archived" : undefined}>
                        <span>
                          <strong>{m.machine_number}</strong> {m.model}
                          <span className="job-muted">
                            {" "}
                            {[m.year, m.registration_number].filter(Boolean).join(" · ")}
                          </span>
                          {machineArchived && <span className="archived-tag">Arkiverad</span>}
                        </span>
                        <span className="job-row">
                          {canPlan && !machineArchived && !archived && (
                            <button type="button" className="button ghost" onClick={() => onNewJob(m.id)}>
                              <Plus size={16} /> Arbetsorder
                            </button>
                          )}
                          {canEdit && !machineArchived && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Ändra ${m.machine_number}`}
                              disabled={busy}
                              onClick={() => setEditing({ kind: "machine", id: m.id })}
                            >
                              <Pencil size={16} />
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={machineArchived ? `Återställ ${m.machine_number}` : `Arkivera ${m.machine_number}`}
                              title={machineArchived ? (archived ? "Återställ kunden först" : "Återställ") : "Arkivera"}
                              disabled={busy || (machineArchived && archived)}
                              onClick={() =>
                                void send(
                                  `/workshop/machines/${m.id}/${machineArchived ? "restore" : "archive"}`,
                                  "POST",
                                  undefined,
                                  machineArchived
                                    ? `${m.machine_number} är återställd.`
                                    : `${m.machine_number} är arkiverad. Den får inga nya order; historiken finns kvar.`,
                                )
                              }
                            >
                              {machineArchived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                            </button>
                          )}
                        </span>
                      </li>
                    );
                  })}
              </ul>
            </li>
          );
        })}
        {visibleCustomers.length === 0 && <li className="job-empty">Inga kunder ännu.</li>}
      </ul>

      {canEdit && (
        <div className="form-grid">
          <div className="job-card">
            <CustomerFields
              title="Ny kund"
              initial={EMPTY_CUSTOMER_FORM}
              busy={busy}
              submitLabel="Spara kund"
              resetAfterSave
              onSubmit={(body) => send("/workshop/customers", "POST", body, `${String(body.name)} är tillagd.`)}
            />
          </div>
          <div className="job-card">
            <MachineFields
              title="Nytt maskinkort"
              initial={EMPTY_MACHINE_FORM}
              customers={activeCustomers}
              busy={busy}
              submitLabel="Spara maskinkort"
              resetAfterSave
              onSubmit={(body) => send("/workshop/machines", "POST", body, `${String(body.machine_number)} är tillagd.`)}
            />
          </div>
        </div>
      )}
    </>
  );
}

function CustomerFields({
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
    if ((await onSubmit(parsed.body)) && resetAfterSave) setForm(EMPTY_CUSTOMER_FORM);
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

function MachineFields({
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
    if ((await onSubmit(parsed.body)) && resetAfterSave) setForm(EMPTY_MACHINE_FORM);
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

export default RegistryPanel;
