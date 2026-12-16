import { useEffect, useMemo, useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import { useOffline } from "../offline/OfflineContext";
import { projectJobList } from "../offline/projection";
import { ChevronRight, RefreshCw } from "lucide-react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest, StockLocation, WorkshopUser } from "../shared/types";
import JobView from "./JobView";
import { PRIORITY_LABELS, flagsPriority, STATUS_LABELS, isClosed, jobDay, myJobs, plannedDayText } from "../shared/jobLogic";
import { todayIso } from "../shared/lots";
import { jobFields, searchList } from "../shared/search";
import type { Customer, Job, Machine, StockPart } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  // The open job, from the address, and how to open another (null: the list).
  openJobId: string | null;
  onOpenJob: (jobId: string | null) => void;
};

// One empty list for every query without an answer, so memos keep.
const NONE: never[] = [];
const LOAD_ERROR = "Kunde inte hämta jobben.";

// What the list and a job need. Kept in the API client's cache: back from
// a job, the list shows at once.
function useJobData() {
  const queries = {
    jobs: useApiQuery<Job[]>("/workshop/work-orders"),
    machines: useApiQuery<Machine[]>("/workshop/machines"),
    customers: useApiQuery<Customer[]>("/workshop/customers"),
    parts: useApiQuery<StockPart[]>("/workshop/parts"),
    // Where material is taken from (the technician's van).
    locations: useApiQuery<StockLocation[]>("/workshop/locations"),
  };
  const all = Object.values(queries);
  return {
    jobs: queries.jobs.data ?? NONE,
    machines: queries.machines.data ?? NONE,
    customers: queries.customers.data ?? NONE,
    parts: queries.parts.data ?? NONE,
    locations: queries.locations.data ?? NONE,
    loading: all.some((query) => query.loading),
    failed: all.find((query) => query.error !== null)?.error ?? null,
    reload: () => all.forEach((query) => query.reload()),
  };
}

// Each job is fetched again at most this often to keep it on the phone.
const PREFETCH_MAX_AGE_MS = 5 * 60 * 1000;
// The most jobs kept ready for a shift without a connection.
const PREFETCH_LIMIT = 30;

// While online, the technician's open jobs are fetched in the background,
// so that they open on site without a connection (the answers are kept on
// the phone by the API client).
function usePrefetchJobs(jobs: Job[], userId: string, online: boolean) {
  const client = useApiClient();
  useEffect(() => {
    if (!online) return;
    const mine = jobs
      .filter((job) => !isClosed(job.status) && (job.assigned_to === userId || job.assigned_to === null))
      .slice(0, PREFETCH_LIMIT);
    for (const job of mine) {
      const path = `/workshop/work-orders/${job.id}`;
      if (!client.isFresh(path, PREFETCH_MAX_AGE_MS)) void client.request(path).catch(() => undefined);
    }
  }, [client, jobs, userId, online]);
}

// Every job the technician has finished, newest first (the page lists
// only the latest few).
function allDone(jobs: Job[], userId: string): Job[] {
  return jobs
    .filter((job) => job.assigned_to === userId && isClosed(job.status))
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
}

// "Mina jobb": the technician's start page, made for a phone.
function MyJobsPage({ apiRequest, currentUser, openJobId: selected, onOpenJob: open }: Props) {
  const { jobs: serverJobs, machines, customers, parts, locations, loading, failed, reload } = useJobData();
  const { online, entries } = useOffline();
  usePrefetchJobs(serverJobs, currentUser.id, online);
  // Started, paused or finished on the phone: shown so until sent.
  const jobs = useMemo(() => projectJobList(serverJobs, entries, currentUser.id), [serverJobs, entries, currentUser.id]);
  const waiting = useMemo(() => new Set(entries.map((entry) => entry.target)), [entries]);
  const error = failed !== null ? workshopErrorMessage(failed, LOAD_ERROR) : "";

  const machineById = useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const [search, setSearch] = useState("");

  if (selected) {
    return (
      <JobView
        key={selected}
        apiRequest={apiRequest}
        currentUser={currentUser}
        jobId={selected}
        parts={parts}
        locations={locations}
        onBack={() => open(null)}
        onChanged={reload}
      />
    );
  }

  const today = todayIso();
  const { running, today: todays, upcoming, unplanned, free, done } = myJobs(jobs, currentUser.id, today);
  // Searching looks through every list on the page and all finished jobs:
  // "c63", "2192" or "2192 c63" find the job on MK 2192 C63.
  const searching = search.trim() !== "";
  const hits = searching
    ? searchList([...running, ...todays, ...upcoming, ...unplanned, ...free, ...allDone(jobs, currentUser.id)], search, (job) => {
        const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
        return jobFields(job, machine, machine ? customerById.get(machine.customer_id) : undefined);
      })
    : [];

  const card = (job: Job) => {
    const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
    const customer = machine ? customerById.get(machine.customer_id) : undefined;
    return (
      <li key={job.id}>
        <button type="button" className="job-list-item" onClick={() => open(job.id)}>
          <span className="job-list-main">
            <span className="job-row spread">
              <strong>{customer?.name ?? `Arbetsorder ${job.order_number}`}</strong>
              <span className="job-row">
                {waiting.has(job.id) && <span className="pending-tag">Väntar på täckning</span>}
                {job.status !== "open" && <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span>}
              </span>
            </span>
            {(flagsPriority(job.priority) || job.planned_date) && (
              <span className="job-row">
                {flagsPriority(job.priority) && (
                  <span className={`priority-pill ${job.priority}`}>{PRIORITY_LABELS[job.priority]}</span>
                )}
                {job.planned_date && !isClosed(job.status) && (
                  <span className={jobDay(job, today) === "overdue" ? "job-late" : "job-muted"}>
                    {jobDay(job, today) === "overdue" ? "Försenad, " : ""}
                    {plannedDayText(job.planned_date, today)}
                  </span>
                )}
              </span>
            )}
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
        <button type="button" className="button ghost" onClick={reload} aria-label="Uppdatera">
          <RefreshCw size={18} />
        </button>
      </div>
      {error && <p className="job-error">{error}</p>}
      <input
        className="job-search"
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Sök maskin, modell, kund eller ordernummer"
        aria-label="Sök bland jobben"
      />
      {loading ? (
        <p className="job-note">Hämtar jobb...</p>
      ) : searching ? (
        <>
          <h2 className="job-subhead">
            Sökträffar <span className="count">{hits.length}</span>
          </h2>
          <ul className="job-list">
            {hits.length ? hits.map(card) : <li className="job-empty">Inget jobb matchar "{search.trim()}".</li>}
          </ul>
        </>
      ) : (
        <>
          {running.length > 0 && (
            <>
              <h2 className="job-subhead">Pågår nu</h2>
              <ul className="job-list">{running.map(card)}</ul>
            </>
          )}
          <h2 className="job-subhead">Idag</h2>
          <ul className="job-list">
            {todays.length ? (
              todays.map(card)
            ) : (
              <li className="job-empty">Inga jobb planerade för idag.</li>
            )}
          </ul>
          {upcoming.length > 0 && (
            <>
              <h2 className="job-subhead">Kommande</h2>
              <ul className="job-list">{upcoming.map(card)}</ul>
            </>
          )}
          {unplanned.length > 0 && (
            <>
              <h2 className="job-subhead">Utan planerad dag</h2>
              <ul className="job-list">{unplanned.map(card)}</ul>
            </>
          )}
          {free.length > 0 && (
            <>
              <h2 className="job-subhead">Lediga jobb</h2>
              <p className="job-note">Öppna ett ledigt jobb och tryck Påbörja för att ta det.</p>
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
