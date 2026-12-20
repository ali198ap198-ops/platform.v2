import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Archive, ArchiveRestore, ArrowLeft, ChevronRight, Mail, Pencil, Phone, Plus } from "lucide-react";
import { PATHS } from "../app/navigation";
import { STATUS_LABELS } from "../shared/jobLogic";
import type { ApiRequest } from "../shared/types";
import { EMPTY_MACHINE_FORM, customerForm, customerTermsText, machineForm } from "./registryLogic";
import { CustomerFields, MachineFields } from "./registryForms";
import { useRegistrySend } from "./useRegistrySend";
import type { Customer, Job, Machine } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  canEdit: boolean;
  canPlan: boolean;
  customer: Customer;
  // Every customer: a machine can be moved to another owner.
  customers: Customer[];
  // This customer's machines, archived ones too.
  machines: Machine[];
  jobs: Job[];
  onChanged: () => void;
  onNewJob: (machineId: string) => void;
};

// One customer: how to reach them, the machines they own, every job on
// those machines, and their prices and terms.
function CustomerDetail({ apiRequest, canEdit, canPlan, customer, customers, machines, jobs, onChanged, onNewJob }: Props) {
  const { error, notice, busy, send } = useRegistrySend(apiRequest, onChanged);
  const [editing, setEditing] = useState(false);
  const [editingMachine, setEditingMachine] = useState<string | null>(null);
  const [addingMachine, setAddingMachine] = useState(false);
  const archived = Boolean(customer.archived_at);
  const terms = customerTermsText(customer);

  const sortedMachines = [...machines].sort((a, b) => {
    if (Boolean(a.archived_at) !== Boolean(b.archived_at)) return a.archived_at ? 1 : -1;
    return a.machine_number.localeCompare(b.machine_number, "sv", { numeric: true });
  });
  const machineById = useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
  const customerJobs = jobs
    .filter((job) => job.machine_id && machineById.has(job.machine_id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const openJobs = (machineId: string) =>
    customerJobs.filter((job) => job.machine_id === machineId && job.status !== "completed" && job.status !== "invoiced").length;
  const owners = customers.filter((c) => !c.archived_at || c.id === customer.id).sort((a, b) => a.name.localeCompare(b.name, "sv"));

  return (
    <div className="customer-page">
      <Link className="back-link" to={PATHS.registry}>
        <ArrowLeft size={16} aria-hidden="true" /> Alla kunder
      </Link>

      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}

      <section className="job-card">
        {editing ? (
          <CustomerFields
            title={`Ändra ${customer.name}`}
            initial={customerForm(customer)}
            busy={busy}
            submitLabel="Spara ändringar"
            onSubmit={(body) =>
              send(`/workshop/customers/${customer.id}`, "PATCH", body, `${String(body.name)} är sparad.`).then((ok) => {
                if (ok) setEditing(false);
                return ok;
              })
            }
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <div className="job-row spread top">
              <div className="registry-main">
                <h2 className="customer-name">
                  {customer.name}
                  {archived && <span className="archived-tag">Arkiverad</span>}
                </h2>
                {customer.customer_number && <span className="job-muted">Kundnummer {customer.customer_number}</span>}
              </div>
              {canEdit && (
                <span className="job-row">
                  {!archived && (
                    <button type="button" className="button secondary" disabled={busy} onClick={() => setEditing(true)}>
                      <Pencil size={16} aria-hidden="true" /> Ändra
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={archived ? `Återställ ${customer.name}` : `Arkivera ${customer.name}`}
                    title={archived ? "Återställ" : "Arkivera"}
                    disabled={busy}
                    onClick={() =>
                      void send(
                        `/workshop/customers/${customer.id}/${archived ? "restore" : "archive"}`,
                        "POST",
                        undefined,
                        archived
                          ? `${customer.name} är återställd.`
                          : `${customer.name} är arkiverad. Kunden får inga nya maskiner eller order; historiken finns kvar.`,
                      )
                    }
                  >
                    {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                  </button>
                </span>
              )}
            </div>
            <dl className="customer-facts">
              {customer.phone && (
                <div>
                  <dt>Telefon</dt>
                  <dd>
                    <a href={`tel:${customer.phone.replace(/[^\d+]/g, "")}`}>
                      <Phone size={14} aria-hidden="true" /> {customer.phone}
                    </a>
                  </dd>
                </div>
              )}
              {customer.email && (
                <div>
                  <dt>E-post</dt>
                  <dd>
                    <a href={`mailto:${customer.email}`}>
                      <Mail size={14} aria-hidden="true" /> {customer.email}
                    </a>
                  </dd>
                </div>
              )}
              {customer.address && (
                <div>
                  <dt>Adress</dt>
                  <dd>{customer.address}</dd>
                </div>
              )}
              {customer.org_number && (
                <div>
                  <dt>Org.nr</dt>
                  <dd>{customer.org_number}</dd>
                </div>
              )}
              <div>
                <dt>Priser</dt>
                <dd>{terms || "Företagets priser"}</dd>
              </div>
              {customer.terms && (
                <div>
                  <dt>Villkor</dt>
                  <dd>{customer.terms}</dd>
                </div>
              )}
            </dl>
          </>
        )}
      </section>

      <div className="job-row spread">
        <h2 className="job-subhead">
          Maskiner <span className="count">{machines.filter((m) => !m.archived_at).length}</span>
        </h2>
        {canEdit && !archived && !addingMachine && (
          <button type="button" className="button secondary" onClick={() => setAddingMachine(true)}>
            <Plus size={16} aria-hidden="true" /> Lägg till maskin
          </button>
        )}
      </div>
      {addingMachine && (
        <div className="job-card">
          <MachineFields
            title={`Ny maskin hos ${customer.name}`}
            initial={{ ...EMPTY_MACHINE_FORM, customer_id: customer.id }}
            customers={owners}
            busy={busy}
            submitLabel="Spara maskin"
            onSubmit={(body) =>
              send("/workshop/machines", "POST", body, `${String(body.machine_number)} är tillagd.`).then((ok) => {
                if (ok) setAddingMachine(false);
                return ok;
              })
            }
            onCancel={() => setAddingMachine(false)}
          />
        </div>
      )}
      <ul className="registry customer-machines">
        {sortedMachines.map((m) => {
          const open = openJobs(m.id);
          const machineArchived = Boolean(m.archived_at);
          return (
            <li key={m.id} className={`job-card${machineArchived ? " archived" : ""}`}>
              {editingMachine === m.id ? (
                <MachineFields
                  title={`Ändra ${m.machine_number}`}
                  initial={machineForm(m)}
                  customers={owners}
                  busy={busy}
                  submitLabel="Spara ändringar"
                  onSubmit={(body) =>
                    send(`/workshop/machines/${m.id}`, "PATCH", body, `${String(body.machine_number)} är sparad.`).then((ok) => {
                      if (ok) setEditingMachine(null);
                      return ok;
                    })
                  }
                  onCancel={() => setEditingMachine(null)}
                />
              ) : (
                <div className="job-row spread top">
                  <div className="registry-main">
                    <strong>
                      {m.machine_number} · {m.model}
                      {machineArchived && <span className="archived-tag">Arkiverad</span>}
                    </strong>
                    <span className="job-muted">
                      {[m.registration_number && `Reg.nr ${m.registration_number}`, m.year && `Årsmodell ${m.year}`]
                        .filter(Boolean)
                        .join(" · ") || "Inga fler uppgifter"}
                    </span>
                    {m.notes && <span className="job-muted">{m.notes}</span>}
                    {open > 0 && <span className="customer-summary">{open === 1 ? "1 öppet jobb" : `${open} öppna jobb`}</span>}
                  </div>
                  <span className="job-row">
                    {canPlan && !machineArchived && !archived && (
                      <button type="button" className="button secondary" onClick={() => onNewJob(m.id)}>
                        <Plus size={16} aria-hidden="true" /> Arbetsorder
                      </button>
                    )}
                    {canEdit && !machineArchived && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Ändra ${m.machine_number}`}
                        disabled={busy}
                        onClick={() => setEditingMachine(m.id)}
                      >
                        <Pencil size={16} />
                      </button>
                    )}
                  </span>
                </div>
              )}
            </li>
          );
        })}
        {machines.length === 0 && <li className="job-empty">Kunden har inga maskiner ännu.</li>}
      </ul>

      <h2 className="job-subhead">
        Arbetsordrar <span className="count">{customerJobs.length}</span>
      </h2>
      <ul className="job-list">
        {customerJobs.map((job) => {
          const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
          return (
            <li key={job.id}>
              <Link className="job-list-item" to={`${PATHS.workOrders}/${encodeURIComponent(job.id)}`}>
                <span className="job-list-main">
                  <strong>
                    {job.order_number} · {machine ? `${machine.machine_number} ${machine.model}` : "Ingen maskin"}
                  </strong>
                  {job.description && <span>{job.description}</span>}
                  <span className="job-muted">
                    <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span> {job.created_at.slice(0, 10)}
                  </span>
                </span>
                <ChevronRight size={20} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
        {customerJobs.length === 0 && <li className="job-empty">Inga arbetsordrar ännu.</li>}
      </ul>
    </div>
  );
}

export default CustomerDetail;
