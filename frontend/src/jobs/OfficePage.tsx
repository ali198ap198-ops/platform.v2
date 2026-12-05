import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { workshopErrorMessage } from "../workshop/messages";
import type { ApiRequest, StockLocation, WorkshopUser } from "../workshop/types";
import { can } from "../roles";
import JobView from "./JobView";
import { PRIORITIES, PRIORITY_LABELS, STATUS_LABELS, formatHours, officeGroups, plannedText } from "./jobLogic";
import { todayIso } from "../workshop/lots";
import type { Customer, Job, Machine, Person, Priority, StockPart } from "./types";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
};

type View = "orders" | "new" | "registry";

type OfficeData = {
  jobs: Job[];
  machines: Machine[];
  customers: Customer[];
  parts: StockPart[];
  technicians: Person[];
  locations: StockLocation[];
};

const NO_DATA: OfficeData = { jobs: [], machines: [], customers: [], parts: [], technicians: [], locations: [] };
const LOAD_ERROR = "Kunde inte hämta arbetsordrarna.";

async function fetchOfficeData(apiRequest: ApiRequest): Promise<OfficeData> {
  const [jobs, machines, customers, parts, technicians, locations] = await Promise.all([
    apiRequest("/workshop/work-orders"),
    apiRequest("/workshop/machines"),
    apiRequest("/workshop/customers"),
    apiRequest("/workshop/parts"),
    apiRequest("/workshop/technicians"),
    apiRequest("/workshop/locations"),
  ]);
  return {
    jobs: jobs as Job[],
    machines: machines as Machine[],
    customers: customers as Customer[],
    parts: parts as StockPart[],
    technicians: technicians as Person[],
    locations: locations as StockLocation[],
  };
}

// The office: hand out jobs, invoice finished ones, keep customers and
// machine cards. Viewers see the lists read-only.
function OfficePage({ apiRequest, currentUser }: Props) {
  const plansJobs = can(currentUser.role, "manage_work_orders");
  const managesRegistry = can(currentUser.role, "manage_registry");
  const [data, setData] = useState<OfficeData>(NO_DATA);
  const { jobs, machines, customers, parts, technicians, locations } = data;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<View>("orders");
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // The machine picked from a machine card's "Arbetsorder" button.
  const [newJobMachine, setNewJobMachine] = useState("");

  // After every change below, and the refresh button.
  async function reload() {
    try {
      setData(await fetchOfficeData(apiRequest));
      setError("");
    } catch (err) {
      setError(workshopErrorMessage(err, LOAD_ERROR));
    } finally {
      setLoading(false);
    }
  }

  // The first load. A response that arrives after the page was left is
  // ignored.
  useEffect(() => {
    let cancelled = false;
    fetchOfficeData(apiRequest)
      .then((loaded) => {
        if (cancelled) return;
        setData(loaded);
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(workshopErrorMessage(err, LOAD_ERROR));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);

  const machineById = useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const personById = useMemo(() => new Map(technicians.map((p) => [p.id, p])), [technicians]);

  if (selected) {
    return (
      <JobView
        key={selected}
        apiRequest={apiRequest}
        currentUser={currentUser}
        jobId={selected}
        parts={parts}
        locations={locations}
        backLabel="Arbetsordrar"
        technicians={plansJobs ? technicians : undefined}
        onBack={() => {
          setSelected(null);
          void reload();
        }}
        onChanged={() => void reload()}
      />
    );
  }

  const describe = (job: Job) => {
    const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
    const customer = machine ? customerById.get(machine.customer_id) : undefined;
    return { machine, customer };
  };

  const query = search.trim().toLowerCase();
  const matches = (job: Job) => {
    if (!query) return true;
    const { machine, customer } = describe(job);
    return [job.order_number, job.description, machine?.machine_number, machine?.model, customer?.name]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  };
  const groups = officeGroups(jobs.filter(matches));
  const today = todayIso();

  const row = (job: Job) => {
    const { machine, customer } = describe(job);
    const person = job.assigned_to ? personById.get(job.assigned_to) : undefined;
    const planned = plannedText(job, today);
    return (
      <li key={job.id}>
        <button type="button" className="job-list-item" onClick={() => setSelected(job.id)}>
          <span className="job-list-main">
            <span className="job-row spread">
              <strong>
                {job.order_number} · {customer?.name ?? "Ingen kund"}
              </strong>
              <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span>
            </span>
            <span>
              {machine ? `${machine.machine_number} · ${machine.model}` : "Ingen maskin"}
              {job.description ? ` – ${job.description}` : ""}
            </span>
            <span className="job-muted">
              {job.priority !== "normal" && (
                <span className={`priority-pill ${job.priority}`}>{PRIORITY_LABELS[job.priority]}</span>
              )}{" "}
              {person ? person.email : job.assigned_to ? "Tilldelad" : "Ej tilldelad"}
              {planned && <span className={planned.late ? "job-late" : undefined}> · {planned.text.toLowerCase()}</span>}
              {job.billed_hours ? ` · ${formatHours(job.billed_hours)}` : ""}
            </span>
          </span>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </li>
    );
  };

  const section = (title: string, list: Job[], empty: string, hint?: string) => (
    <>
      <h2 className="job-subhead">
        {title} <span className="count">{list.length}</span>
      </h2>
      {hint && list.length > 0 && <p className="job-note">{hint}</p>}
      <ul className="job-list">{list.length ? list.map(row) : <li className="job-empty">{empty}</li>}</ul>
    </>
  );

  return (
    <div className="job-page wide">
      <div className="job-row spread">
        <h1>Arbetsordrar</h1>
        <button type="button" className="button ghost" onClick={() => void reload()} aria-label="Uppdatera">
          <RefreshCw size={18} />
        </button>
      </div>

      <div className="segmented" role="tablist">
        <button type="button" role="tab" aria-selected={view === "orders"} onClick={() => setView("orders")}>
          Översikt
        </button>
        {plansJobs && (
          <button type="button" role="tab" aria-selected={view === "new"} onClick={() => setView("new")}>
            <Plus size={16} /> Ny arbetsorder
          </button>
        )}
        <button type="button" role="tab" aria-selected={view === "registry"} onClick={() => setView("registry")}>
          Kunder och maskiner
        </button>
      </div>

      {(error || notice) && (
        <p className={error ? "job-error" : "job-success"} role="status">
          {error || notice}
        </p>
      )}

      {loading ? (
        <p className="job-note">Hämtar...</p>
      ) : view === "orders" ? (
        <>
          <input
            className="job-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Sök kund, maskin eller ordernummer"
          />
          {section(
            "Klara att fakturera",
            groups.toInvoice,
            "Inget väntar på fakturering.",
            plansJobs ? "Öppna en order för att se underlaget, kopiera det och markera den fakturerad." : undefined,
          )}
          {section("Pågår", groups.active, "Inga jobb pågår.")}
          {section("Ej påbörjade", groups.waiting, "Inga nya jobb.")}
          {section("Senast fakturerade", groups.invoiced, "Inget fakturerat ännu.")}
        </>
      ) : view === "new" && plansJobs ? (
        <NewJobForm
          key={newJobMachine}
          initialMachine={newJobMachine}
          apiRequest={apiRequest}
          machines={machines}
          customerById={customerById}
          technicians={technicians}
          onCreated={async (job) => {
            await reload();
            setView("orders");
            setNewJobMachine("");
            setNotice(`Arbetsorder ${job.order_number} är skapad.`);
          }}
        />
      ) : (
        <Registry
          apiRequest={apiRequest}
          canEdit={managesRegistry}
          customers={customers}
          machines={machines}
          onChanged={() => void reload()}
          onNewJob={(machineId) => {
            setNewJobMachine(machineId);
            setView("new");
          }}
        />
      )}
    </div>
  );
}

function NewJobForm({
  initialMachine,
  apiRequest,
  machines,
  customerById,
  technicians,
  onCreated,
}: {
  initialMachine: string;
  apiRequest: ApiRequest;
  machines: Machine[];
  customerById: Map<string, Customer>;
  technicians: Person[];
  onCreated: (job: Job) => void | Promise<void>;
}) {
  const [machineId, setMachineId] = useState(initialMachine);
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const [plannedDate, setPlannedDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const sorted = [...machines].sort((a, b) => a.machine_number.localeCompare(b.machine_number, "sv"));
  const customer = machineId ? customerById.get(machines.find((m) => m.id === machineId)?.customer_id ?? "") : undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const job = (await apiRequest("/workshop/work-orders", {
        method: "POST",
        body: JSON.stringify({
          machine_id: machineId || null,
          description: description.trim() || null,
          assigned_to: assignee || null,
          priority,
          planned_date: plannedDate || null,
        }),
      })) as Job;
      await onCreated(job);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skapa arbetsordern."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="job-card job-form" onSubmit={submit}>
      <h2>Ny arbetsorder</h2>
      <p className="job-note">Ordernumret sätts automatiskt. Kund och adress följer med maskinen.</p>
      <label className="job-field">
        <span>Maskin</span>
        <select value={machineId} onChange={(event) => setMachineId(event.target.value)}>
          <option value="">Ingen maskin</option>
          {sorted.map((machine) => (
            <option key={machine.id} value={machine.id}>
              {machine.machine_number} · {machine.model} · {customerById.get(machine.customer_id)?.name ?? ""}
            </option>
          ))}
        </select>
      </label>
      {customer && (
        <p className="job-note">
          {customer.name}
          {customer.phone ? `, ${customer.phone}` : ""}
          {customer.address ? `, ${customer.address}` : ""}
        </p>
      )}
      <label className="job-field">
        <span>Uppdrag</span>
        <textarea
          rows={3}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Vad ska göras? T.ex. 500-timmarsservice, läcker hydraulolja."
        />
      </label>
      <label className="job-field">
        <span>Tekniker</span>
        <select value={assignee} onChange={(event) => setAssignee(event.target.value)}>
          <option value="">Ej tilldelad (ledigt jobb)</option>
          {technicians.map((person) => (
            <option key={person.id} value={person.id}>
              {person.email}
            </option>
          ))}
        </select>
      </label>
      <div className="job-row">
        <label className="job-field grow">
          <span>Prioritet</span>
          <select value={priority} onChange={(event) => setPriority(event.target.value as Priority)}>
            {PRIORITIES.map((option) => (
              <option key={option} value={option}>
                {PRIORITY_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
        <label className="job-field grow">
          <span>Planerad dag (valfri)</span>
          <input type="date" value={plannedDate} onChange={(event) => setPlannedDate(event.target.value)} />
        </label>
      </div>
      {error && <p className="job-error">{error}</p>}
      <button type="submit" className="button primary big" disabled={busy}>
        Skapa arbetsorder
      </button>
    </form>
  );
}

function Registry({
  apiRequest,
  canEdit,
  customers,
  machines,
  onChanged,
  onNewJob,
}: {
  apiRequest: ApiRequest;
  canEdit: boolean;
  customers: Customer[];
  machines: Machine[];
  onChanged: () => void;
  onNewJob: (machineId: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [customer, setCustomer] = useState({ name: "", phone: "", address: "" });
  const [machine, setMachine] = useState({
    machine_number: "",
    model: "",
    registration_number: "",
    year: "",
    customer_id: "",
  });

  async function post(path: string, body: unknown, done: () => void) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(path, { method: "POST", body: JSON.stringify(body) });
      done();
      onChanged();
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara."));
    } finally {
      setBusy(false);
    }
  }

  const sortedCustomers = [...customers].sort((a, b) => a.name.localeCompare(b.name, "sv"));

  return (
    <>
      {error && <p className="job-error">{error}</p>}
      <ul className="registry">
        {sortedCustomers.map((c) => (
          <li key={c.id} className="job-card">
            <strong>{c.name}</strong>
            <span className="job-muted">{[c.phone, c.address].filter(Boolean).join(" · ") || "Inga kontaktuppgifter"}</span>
            <ul className="machine-list">
              {machines
                .filter((m) => m.customer_id === c.id)
                .map((m) => (
                  <li key={m.id}>
                    <span>
                      <strong>{m.machine_number}</strong> {m.model}
                      <span className="job-muted">
                        {" "}
                        {[m.year, m.registration_number].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {canEdit && (
                      <button type="button" className="button ghost" onClick={() => onNewJob(m.id)}>
                        <Plus size={16} /> Arbetsorder
                      </button>
                    )}
                  </li>
                ))}
            </ul>
          </li>
        ))}
        {sortedCustomers.length === 0 && <li className="job-empty">Inga kunder ännu.</li>}
      </ul>

      {canEdit && (
        <div className="form-grid">
          <form
            className="job-card job-form"
            onSubmit={(event) => {
              event.preventDefault();
              void post(
                "/workshop/customers",
                {
                  name: customer.name.trim(),
                  phone: customer.phone.trim() || null,
                  address: customer.address.trim() || null,
                },
                () => setCustomer({ name: "", phone: "", address: "" }),
              );
            }}
          >
            <h2>Ny kund</h2>
            <label className="job-field">
              <span>Namn</span>
              <input required value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} />
            </label>
            <label className="job-field">
              <span>Telefon</span>
              <input type="tel" value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} />
            </label>
            <label className="job-field">
              <span>Adress</span>
              <input value={customer.address} onChange={(e) => setCustomer({ ...customer, address: e.target.value })} />
            </label>
            <button type="submit" className="button primary" disabled={busy}>
              Spara kund
            </button>
          </form>

          <form
            className="job-card job-form"
            onSubmit={(event) => {
              event.preventDefault();
              void post(
                "/workshop/machines",
                {
                  machine_number: machine.machine_number.trim(),
                  model: machine.model.trim(),
                  registration_number: machine.registration_number.trim() || null,
                  year: machine.year ? Number(machine.year) : null,
                  customer_id: machine.customer_id,
                },
                () => setMachine({ machine_number: "", model: "", registration_number: "", year: "", customer_id: "" }),
              );
            }}
          >
            <h2>Nytt maskinkort</h2>
            <label className="job-field">
              <span>Ägare</span>
              <select
                required
                value={machine.customer_id}
                onChange={(e) => setMachine({ ...machine, customer_id: e.target.value })}
              >
                <option value="">Välj kund</option>
                {sortedCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="job-field">
              <span>MK-nummer</span>
              <input
                required
                value={machine.machine_number}
                onChange={(e) => setMachine({ ...machine, machine_number: e.target.value })}
                placeholder="MK-1234"
              />
            </label>
            <label className="job-field">
              <span>Modell</span>
              <input required value={machine.model} onChange={(e) => setMachine({ ...machine, model: e.target.value })} />
            </label>
            <div className="job-row">
              <label className="job-field">
                <span>Reg.nr</span>
                <input
                  value={machine.registration_number}
                  onChange={(e) => setMachine({ ...machine, registration_number: e.target.value })}
                />
              </label>
              <label className="job-field">
                <span>Årsmodell</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="1900"
                  max="2100"
                  value={machine.year}
                  onChange={(e) => setMachine({ ...machine, year: e.target.value })}
                />
              </label>
            </div>
            <button type="submit" className="button primary" disabled={busy}>
              Spara maskinkort
            </button>
          </form>
        </div>
      )}
    </>
  );
}

export default OfficePage;
