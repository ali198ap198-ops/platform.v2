import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useApiQuery } from "../api/query";
import { OFFICE_PATHS, PATHS, jobPath, type OfficeView } from "../app/navigation";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest, StockLocation, WorkshopUser } from "../shared/types";
import { can } from "../shared/roles";
import JobView from "../field/JobView";
import MachinePicker from "../shared/MachinePicker";
import { jobFields, matchesSearch } from "../shared/search";
import ErpPanel from "./ErpPanel";
import CompanyPage from "./CompanyPage";
import CustomersPanel from "./CustomersPanel";
import MachinesPanel from "./MachinesPanel";
import SchedulePanel from "./SchedulePanel";
import { activeMachines } from "./registryLogic";
import { PRIORITIES, PRIORITY_LABELS, flagsPriority, formatHours, officeGroups, plannedText } from "../shared/jobLogic";
import { todayIso } from "../shared/lots";
import type { Customer, Job, Machine, Person, Priority, StockPart } from "../shared/jobTypes";
import { personName } from "../shared/utils";
import BriefingPanel from "../ai/BriefingPanel";
import { hasAssistant } from "../ai/assistant";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  // The tab, from the address.
  view: OfficeView;
};

// One empty list for every query without an answer, so memos keep.
const NONE: never[] = [];
const LOAD_ERROR = "Kunde inte hämta arbetsordrarna.";

// Set by the page that sends the user here, e.g. after a new order.
type OfficeLocationState = { notice?: string } | null;

// Everything the office's lists show. Kept in the API client's cache, so
// coming back to a tab shows it at once while it is fetched again.
function useOfficeData() {
  const queries = {
    jobs: useApiQuery<Job[]>("/workshop/work-orders"),
    machines: useApiQuery<Machine[]>("/workshop/machines"),
    customers: useApiQuery<Customer[]>("/workshop/customers"),
    parts: useApiQuery<StockPart[]>("/workshop/parts"),
    technicians: useApiQuery<Person[]>("/workshop/technicians"),
    locations: useApiQuery<StockLocation[]>("/workshop/locations"),
  };
  const all = Object.values(queries);
  return {
    jobs: queries.jobs.data ?? NONE,
    machines: queries.machines.data ?? NONE,
    customers: queries.customers.data ?? NONE,
    parts: queries.parts.data ?? NONE,
    technicians: queries.technicians.data ?? NONE,
    locations: queries.locations.data ?? NONE,
    loading: all.some((query) => query.loading),
    error: all.find((query) => query.error !== null)?.error ?? null,
    reload: () => all.forEach((query) => query.reload()),
  };
}

// The office: hand out jobs, invoice finished ones, keep customers and
// machine cards. Viewers see the lists read-only.
function OfficePage({ apiRequest, currentUser, view }: Props) {
  const plansJobs = can(currentUser.role, "manage_work_orders");
  const managesRegistry = can(currentUser.role, "manage_registry");
  const setsPrices = can(currentUser.role, "invoice");
  const integrates = can(currentUser.role, "manage_integrations");
  const { jobs, machines, customers, parts, technicians, locations, loading, error: loadError, reload } = useOfficeData();
  const error = loadError !== null ? workshopErrorMessage(loadError, LOAD_ERROR) : "";
  const navigate = useNavigate();
  const params = useParams();
  const selected = params.jobId ?? null;
  const customerId = params.customerId ?? null;
  // The machine picked from a machine card's "Arbetsorder" button.
  const newJobMachine = useSearchParams()[0].get("maskin") ?? "";
  const notice = (useLocation().state as OfficeLocationState)?.notice ?? "";
  const [search, setSearch] = useState("");
  // On a phone the tabs slide sideways: keep the open one in view.
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [view, selected]);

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
        machines={plansJobs ? machines : undefined}
        customers={customers}
        onBack={() => navigate(PATHS.workOrders)}
        onChanged={reload}
      />
    );
  }

  const describe = (job: Job) => {
    const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
    const customer = machine ? customerById.get(machine.customer_id) : undefined;
    return { machine, customer };
  };

  // Every word anywhere: "c63", "2192" or "2192 c63" find MK 2192 C63.
  const matches = (job: Job) => {
    const { machine, customer } = describe(job);
    return matchesSearch(search, jobFields(job, machine, customer));
  };
  const groups = officeGroups(jobs.filter(matches));
  const today = todayIso();

  const row = (job: Job) => {
    const { machine, customer } = describe(job);
    const person = job.assigned_to ? personById.get(job.assigned_to) : undefined;
    const planned = plannedText(job, today);
    return (
      <li key={job.id}>
        <button type="button" className="job-list-item" onClick={() => navigate(jobPath(currentUser.role, job.id))}>
          <span className="job-list-main">
            <span className="job-row spread">
              <strong>
                {job.order_number} · {customer?.name ?? "Ingen kund"}
              </strong>
            </span>
            <span>
              {machine ? `${machine.machine_number} · ${machine.model}` : "Ingen maskin"}
              {job.description ? ` – ${job.description}` : ""}
            </span>
            <span className="job-muted">
              {flagsPriority(job.priority) && (
                <span className={`priority-pill ${job.priority}`}>{PRIORITY_LABELS[job.priority]}</span>
              )}{" "}
              {person ? personName(person.email) : job.assigned_to ? "Tilldelad" : "Ej tilldelad"}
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

  const tabs: [OfficeView, string][] = [
    ["orders", "Översikt"],
    ["schedule", "Schema"],
    ...(plansJobs ? ([["new", "Ny arbetsorder"]] as [OfficeView, string][]) : []),
    ["registry", "Kunder"],
    ["machines", "Maskiner"],
    ["company", "Företaget"],
    ...(integrates ? ([["pyramid", "Pyramid"]] as [OfficeView, string][]) : []),
  ];

  return (
    <div className={`job-page wide${view === "schedule" ? " full" : ""}`}>
      <div className="job-row spread">
        <h1>{view === "orders" || view === "new" ? "Arbetsordrar" : tabs.find(([id]) => id === view)?.[1]}</h1>
        <button type="button" className="button ghost" onClick={reload} aria-label="Uppdatera">
          <RefreshCw size={18} />
        </button>
      </div>

      <nav className="segmented page-tabs" aria-label="Kontoret" ref={tabsRef}>
        {tabs.map(([id, label]) => (
          <Link key={id} to={OFFICE_PATHS[id]} aria-current={view === id ? "page" : undefined}>
            {id === "new" && <Plus size={16} aria-hidden="true" />} {label}
          </Link>
        ))}
      </nav>

      {(error || notice) && (
        <p className={error ? "job-error" : "job-success"} role="status">
          {error || notice}
        </p>
      )}

      {loading ? (
        <p className="job-note">Hämtar...</p>
      ) : view === "orders" ? (
        <>
          {hasAssistant(currentUser.role) && <BriefingPanel />}
          <input
            className="job-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Sök kund, maskin, modell, reg.nr eller ordernummer"
            aria-label="Sök arbetsorder"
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
          machines={activeMachines(machines, customers, null)}
          customerById={customerById}
          technicians={technicians}
          onCreated={(job) =>
            navigate(PATHS.workOrders, { state: { notice: `Arbetsorder ${job.order_number} är skapad.` } satisfies OfficeLocationState })
          }
        />
      ) : view === "pyramid" && integrates ? (
        <ErpPanel apiRequest={apiRequest} currentUser={currentUser} />
      ) : view === "schedule" ? (
        <SchedulePanel
          apiRequest={apiRequest}
          role={currentUser.role}
          canPlan={plansJobs}
          jobs={jobs}
          machines={machines}
          customers={customers}
          technicians={technicians}
        />
      ) : view === "company" ? (
        <CompanyPage apiRequest={apiRequest} currentUser={currentUser} canEdit={setsPrices} />
      ) : view === "machines" ? (
        <MachinesPanel
          apiRequest={apiRequest}
          canEdit={managesRegistry}
          canPlan={plansJobs}
          customers={customers}
          machines={machines}
          onChanged={reload}
          onNewJob={(machineId) => navigate(`${PATHS.newWorkOrder}?maskin=${encodeURIComponent(machineId)}`)}
        />
      ) : (
        <CustomersPanel
          apiRequest={apiRequest}
          canEdit={managesRegistry}
          canPlan={plansJobs}
          customers={customers}
          machines={machines}
          jobs={jobs}
          customerId={customerId}
          onChanged={reload}
          onNewJob={(machineId) => navigate(`${PATHS.newWorkOrder}?maskin=${encodeURIComponent(machineId)}`)}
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
  // Machines that can get a new order, sorted.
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
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
          customer_reference: reference.trim() || null,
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
      <div className="job-field">
        <span>Maskin</span>
        <MachinePicker machines={machines} customerById={customerById} value={machineId} onChange={setMachineId} />
      </div>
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
              {personName(person.email)}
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
      <label className="job-field">
        <span>Er referens (valfri)</span>
        <input
          value={reference}
          maxLength={100}
          onChange={(event) => setReference(event.target.value)}
          placeholder="Kundens namn, rekvisition eller ordernummer – står på fakturaunderlaget"
        />
      </label>
      {error && <p className="job-error">{error}</p>}
      <button type="submit" className="button primary big" disabled={busy}>
        Skapa arbetsorder
      </button>
    </form>
  );
}

export default OfficePage;
