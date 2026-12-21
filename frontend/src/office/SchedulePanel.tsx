import { useMemo, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Mail } from "lucide-react";
import { useApiQuery } from "../api/query";
import { jobPath } from "../app/navigation";
import { workshopErrorMessage } from "../shared/messages";
import { PRIORITY_LABELS, flagsPriority, isClosed, STATUS_LABELS } from "../shared/jobLogic";
import { addDays, todayIso } from "../shared/lots";
import { personName } from "../shared/utils";
import type { UserRole } from "../shared/roles";
import type { ApiRequest } from "../shared/types";
import type { Customer, Job, Machine, Person } from "../shared/jobTypes";
import {
  UNASSIGNED,
  cellKey,
  dayLabel,
  dayLoad,
  daySheetsText,
  scheduleCells,
  startWeek,
  toPlan,
  weekDays,
  weekTitle,
  type DaySheetsResult,
} from "./scheduleLogic";

type Props = {
  apiRequest: ApiRequest;
  role: UserRole;
  canPlan: boolean;
  jobs: Job[];
  machines: Machine[];
  customers: Customer[];
  technicians: Person[];
};

type EmailStatus = { enabled: boolean; mode: "smtp" | "log" | "off" };

// Where a job is being moved: a technician (UNASSIGNED for none) and a
// day (null: back to "Att planera").
type Target = { person: string; day: string | null };

// The technicians' week: one row per technician, one column per day. Drag
// a job to a cell, or tap it and choose technician and day. Each day can
// be mailed to the technicians as job sheets.
function SchedulePanel({ apiRequest, role, canPlan, jobs, machines, customers, technicians }: Props) {
  const today = todayIso();
  const [start, setStart] = useState(() => startWeek(today));
  const [weekend, setWeekend] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Target>({ person: UNASSIGNED, day: null });
  const [dropTarget, setDropTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const email = useApiQuery<EmailStatus>("/workshop/email-status");

  const machineById = useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const days = weekDays(start, weekend);
  const people = technicians.map((person) => person.id);
  const { cells, others } = scheduleCells(jobs, days, people);
  const planList = toPlan(jobs, today, start);
  const selectedJob = selected ? jobs.find((job) => job.id === selected) ?? null : null;
  const nameOf = (id: string) => {
    const person = technicians.find((each) => each.id === id);
    return person ? personName(person.email) : "Annan användare";
  };
  const rows: { id: string; name: string }[] = [
    ...technicians.map((person) => ({ id: person.id, name: personName(person.email) })),
    ...others.map((id) => ({ id, name: nameOf(id) })),
    { id: UNASSIGNED, name: "Ej tilldelad" },
  ];

  const where = (job: Job) => {
    const machine = job.machine_id ? machineById.get(job.machine_id) : undefined;
    const customer = machine ? customerById.get(machine.customer_id) : undefined;
    return { machine, customer };
  };

  async function move(job: Job, target: Target) {
    if (!canPlan || isClosed(job.status)) return;
    const assigned = target.person || null;
    if (job.assigned_to === assigned && job.planned_date === target.day) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/workshop/work-orders/${job.id}`, {
        method: "PATCH",
        body: JSON.stringify({ assigned_to: assigned, planned_date: target.day }),
        queue: false,
      });
      const who = assigned ? nameOf(assigned) : "ingen tekniker";
      setNotice(
        target.day
          ? `${job.order_number} är planerad ${dayLabel(target.day)} för ${who}.`
          : `${job.order_number} har ingen dag längre och ligger under Att planera.`,
      );
      setSelected(null);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte flytta jobbet."));
    } finally {
      setBusy(false);
    }
  }

  async function mailDay(day: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = (await apiRequest("/workshop/work-orders/email-day-sheets", {
        method: "POST",
        body: JSON.stringify({ day }),
        queue: false,
      })) as DaySheetsResult;
      const sent = result.sent.map((each) => ({ name: nameOf(each.user_id), jobs: each.orders.length }));
      setNotice(daySheetsText(day, sent, result.unassigned, email.data?.mode ?? "smtp"));
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skicka arbetsordrarna."));
    } finally {
      setBusy(false);
    }
  }

  function pick(job: Job) {
    if (selected === job.id) {
      setSelected(null);
      return;
    }
    setSelected(job.id);
    setDraft({ person: job.assigned_to ?? UNASSIGNED, day: job.planned_date ?? today });
  }

  const dragProps = (job: Job) =>
    canPlan && !isClosed(job.status)
      ? {
          draggable: true,
          onDragStart: (event: DragEvent) => {
            event.dataTransfer.setData("text/plain", job.id);
            event.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const dropProps = (key: string, target: Target) =>
    canPlan
      ? {
          onDragOver: (event: DragEvent) => {
            event.preventDefault();
            setDropTarget(key);
          },
          onDragLeave: () => setDropTarget((current) => (current === key ? "" : current)),
          onDrop: (event: DragEvent) => {
            event.preventDefault();
            setDropTarget("");
            const job = jobs.find((each) => each.id === event.dataTransfer.getData("text/plain"));
            if (job) void move(job, target);
          },
        }
      : {};

  const chip = (job: Job, late = false) => {
    const { machine, customer } = where(job);
    const closed = isClosed(job.status);
    return (
      <li key={job.id}>
        <button
          type="button"
          className={`schedule-job priority-${job.priority}${closed ? " done" : ""}${selected === job.id ? " selected" : ""}`}
          onClick={() => pick(job)}
          aria-pressed={selected === job.id}
          title={closed ? STATUS_LABELS[job.status] : canPlan ? "Dra till en dag, eller tryck för att planera" : undefined}
          {...dragProps(job)}
        >
          <span className="schedule-job-top">
            <strong>{job.order_number}</strong>
            {flagsPriority(job.priority) && (
              <span className={`priority-pill ${job.priority}`}>{PRIORITY_LABELS[job.priority]}</span>
            )}
            {late && <span className="job-late">Försenad {job.planned_date ? dayLabel(job.planned_date) : ""}</span>}
            {closed && <span className="muted">{STATUS_LABELS[job.status]}</span>}
          </span>
          <span className="schedule-job-text">{customer?.name ?? "Ingen kund"}</span>
          <span className="schedule-job-text muted">
            {machine ? machine.model : job.description ?? "Ingen maskin"}
          </span>
        </button>
      </li>
    );
  };

  const canMail = canPlan && email.data?.enabled !== false;

  return (
    <div className="schedule">
      <div className="schedule-toolbar">
        <div className="schedule-week">
          <button type="button" className="button ghost" aria-label="Förra veckan" onClick={() => setStart(addDays(start, -7))}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <h2>{weekTitle(days)}</h2>
          <button type="button" className="button ghost" aria-label="Nästa vecka" onClick={() => setStart(addDays(start, 7))}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          {start !== startWeek(today) && (
            <button type="button" className="button" onClick={() => setStart(startWeek(today))}>
              Till idag
            </button>
          )}
        </div>
        <label className="job-check">
          <input type="checkbox" checked={weekend} onChange={(event) => setWeekend(event.target.checked)} /> Visa helgen
        </label>
      </div>
      {canPlan && (
        <p className="job-note">
          Dra ett jobb till en tekniker och en dag, eller tryck på jobbet och välj. Kuvertet vid en dag skickar dagens
          arbetsordrar som PDF till varje tekniker.
        </p>
      )}

      {(error || notice) && (
        <p className={error ? "job-error" : "job-success"} role="status">
          {error || notice}
        </p>
      )}

      {selectedJob && (
        <div className="job-card schedule-editor">
          <div className="job-row spread">
            <strong>
              {selectedJob.order_number} · {where(selectedJob).customer?.name ?? "Ingen kund"}
            </strong>
            <Link to={jobPath(role, selectedJob.id)}>Öppna ordern</Link>
          </div>
          {canPlan && !isClosed(selectedJob.status) ? (
            <div className="job-row schedule-editor-fields">
              <label className="job-field grow">
                <span>Tekniker</span>
                <select value={draft.person} onChange={(event) => setDraft({ ...draft, person: event.target.value })}>
                  <option value={UNASSIGNED}>Ej tilldelad</option>
                  {technicians.map((person) => (
                    <option key={person.id} value={person.id}>
                      {personName(person.email)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="job-field grow">
                <span>Dag</span>
                <input type="date" value={draft.day ?? ""} onChange={(event) => setDraft({ ...draft, day: event.target.value || null })} />
              </label>
              <button type="button" className="button primary" disabled={busy} onClick={() => void move(selectedJob, draft)}>
                Spara
              </button>
              {selectedJob.planned_date && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void move(selectedJob, { person: selectedJob.assigned_to ?? UNASSIGNED, day: null })}
                >
                  Ta bort dagen
                </button>
              )}
            </div>
          ) : (
            <p className="muted">{isClosed(selectedJob.status) ? `${STATUS_LABELS[selectedJob.status]}.` : "Bara kontoret planerar jobb."}</p>
          )}
        </div>
      )}

      <div className="schedule-layout">
        <section
          className={`schedule-unplanned${dropTarget === "plan" ? " drop" : ""}`}
          aria-label="Att planera"
          {...dropProps("plan", { person: UNASSIGNED, day: null })}
        >
          <h3>
            Att planera <span className="count">{planList.length}</span>
          </h3>
          <ul>
            {planList.length ? (
              planList.map(({ job, late }) => chip(job, late))
            ) : (
              <li className="job-empty">Allt är planerat.</li>
            )}
          </ul>
        </section>

        <div className="schedule-scroll">
          <table className="schedule-grid" style={{ ["--days" as string]: days.length }}>
            <thead>
              <tr>
                <th scope="col" className="schedule-person">Tekniker</th>
                {days.map((day) => {
                  const load = dayLoad(jobs, day);
                  return (
                    <th key={day} scope="col" className={day === today ? "today" : undefined}>
                      <span className="schedule-day">
                        <span>
                          {dayLabel(day)}
                          {day === today && <small> · idag</small>}
                          <small className="muted schedule-load">{load ? `${load} jobb` : "inga jobb"}</small>
                        </span>
                        {canMail && load > 0 && day >= today && (
                          <button
                            type="button"
                            className="button ghost schedule-mail"
                            disabled={busy}
                            aria-label={`Skicka arbetsordrarna för ${dayLabel(day)} till teknikerna`}
                            title="Skicka dagens arbetsordrar till teknikerna"
                            onClick={() => void mailDay(day)}
                          >
                            <Mail size={16} aria-hidden="true" />
                          </button>
                        )}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id || "none"} className={row.id === UNASSIGNED ? "unassigned" : undefined}>
                  <th scope="row" className="schedule-person">
                    {row.name}
                  </th>
                  {days.map((day) => {
                    const key = cellKey(row.id, day);
                    const list = cells.get(key) ?? [];
                    return (
                      <td
                        key={day}
                        className={`${day === today ? "today" : ""}${dropTarget === key ? " drop" : ""}`}
                        aria-label={`${row.name}, ${dayLabel(day)}`}
                        {...dropProps(key, { person: row.id, day })}
                      >
                        <ul>{list.map((job) => chip(job))}</ul>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default SchedulePanel;
