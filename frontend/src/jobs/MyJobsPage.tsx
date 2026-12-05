import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { workshopErrorMessage } from "../workshop/messages";
import type { ApiRequest, WorkshopUser } from "../workshop/types";
import JobView from "./JobView";
import { STATUS_LABELS, myJobs } from "./jobLogic";
import type { Customer, Job, Machine, StockPart } from "./types";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  // A job to open directly (e.g. from the office's list).
  openJobId?: string | null;
  onOpenJob?: (jobId: string | null) => void;
};

// "Mina jobb": the technician's start page, made for a phone.
function MyJobsPage({ apiRequest, currentUser, openJobId = null, onOpenJob }: Props) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [parts, setParts] = useState<StockPart[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [localOpen, setLocalOpen] = useState<string | null>(null);
  const selected = onOpenJob ? openJobId : localOpen;
  const open = onOpenJob ?? setLocalOpen;

  const reload = useCallback(async () => {
    try {
      const [j, m, c, p] = await Promise.all([
        apiRequest("/workshop/work-orders"),
        apiRequest("/workshop/machines"),
        apiRequest("/workshop/customers"),
        apiRequest("/workshop/parts"),
      ]);
      setJobs(j as Job[]);
      setMachines(m as Machine[]);
      setCustomers(c as Customer[]);
      setParts(p as StockPart[]);
      setError("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte hämta jobben."));
    } finally {
      setLoading(false);
    }
  }, [apiRequest]);

  useEffect(() => {
    void reload();
    // Load once; JobView asks for a reload after every change.
  }, []);

  const machineById = useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  if (selected) {
    return (
      <JobView
        key={selected}
        apiRequest={apiRequest}
        currentUser={currentUser}
        jobId={selected}
        parts={parts}
        onBack={() => {
          open(null);
          void reload();
        }}
        onChanged={() => void reload()}
      />
    );
  }

  const { mine, free, done } = myJobs(jobs, currentUser.id);

  const card = (job: Job) => {
    const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
    const customer = machine ? customerById.get(machine.customer_id) : undefined;
    return (
      <li key={job.id}>
        <button type="button" className="job-list-item" onClick={() => open(job.id)}>
          <span className="job-list-main">
            <span className="job-row spread">
              <strong>{customer?.name ?? `Arbetsorder ${job.order_number}`}</strong>
              <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span>
            </span>
            {machine && (
              <span>
                {machine.machine_number} · {machine.model}
              </span>
            )}
            {job.description && <span className="job-muted">{job.description}</span>}
            {customer?.address && <span className="job-muted">{customer.address}</span>}
          </span>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </li>
    );
  };

  return (
    <div className="job-page">
      <div className="job-row spread">
        <h1>Mina jobb</h1>
        <button type="button" className="button ghost" onClick={() => void reload()} aria-label="Uppdatera">
          <RefreshCw size={18} />
        </button>
      </div>
      {error && <p className="job-error">{error}</p>}
      {loading ? (
        <p className="job-note">Hämtar jobb...</p>
      ) : (
        <>
          <ul className="job-list">
            {mine.length ? mine.map(card) : <li className="job-empty">Du har inga öppna jobb just nu.</li>}
          </ul>
          {free.length > 0 && (
            <>
              <h2 className="job-subhead">Lediga jobb</h2>
              <p className="job-note">Öppna ett ledigt jobb för att ta det. Klockan startar direkt.</p>
              <ul className="job-list">{free.map(card)}</ul>
            </>
          )}
          {done.length > 0 && (
            <>
              <h2 className="job-subhead">Nyligen klara</h2>
              <ul className="job-list">{done.map(card)}</ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

export default MyJobsPage;
