import { useState } from "react";
import { Link } from "react-router";
import { PATHS, jobPath } from "../app/navigation";
import { STATUS_LABELS } from "../shared/jobLogic";
import type { WorkOrderStatus } from "../shared/jobTypes";
import { can, worksInTheField, type UserRole } from "../shared/roles";
import { boardColumns, boardJobs, columnOf, type Board, type BoardJob } from "./addons";
import { useAction, useAddon, type Action } from "./requests";
import { Empty, Page } from "./ui";

function JobCard({ job, board, role, action }: { job: BoardJob; board: Board; role: UserRole; action: Action }) {
  const planner = can(role, "manage_work_orders");
  const change = (body: Record<string, string | null>) =>
    void action.run((request) => request(`/workshop/work-orders/${job.id}`, { method: "PATCH", body: JSON.stringify(body) }), `Order ${job.order_number} är ändrad.`);
  const facts = [job.customer_name, job.machine_number, job.model, job.registration_number, job.serial_number && `serienr ${job.serial_number}`].filter(Boolean).join(", ");
  return (
    <article className="addon-job" draggable={planner} onDragStart={(event) => event.dataTransfer.setData("text/plain", job.id)}>
      <div className="addon-head">
        {/* A technician's own list holds only the jobs they may open. */}
        {worksInTheField(role) && role !== "warehouse" ? <strong>Order {job.order_number}</strong> : <Link to={jobPath(role, job.id)}><strong>Order {job.order_number}</strong></Link>}
        {job.risk && <span className={`addon-tag ${job.risk === "late" ? "bad" : "warn"}`}>{job.risk === "late" ? "Försenad" : "Riskerar att bli sen"}</span>}
      </div>
      <div>{job.description}</div>
      <div className="addon-muted">{[facts, STATUS_LABELS[job.status as WorkOrderStatus]].filter(Boolean).join(", ")}</div>
      {job.obstacles.length > 0 && <ul>{job.obstacles.map((each) => <li key={each.text}>{each.text} <Link to={each.href}>{each.action}</Link></li>)}</ul>}
      {job.actions.length > 0 && <ul>{job.actions.map((each) => <li key={each.text}><Link to={each.href}>{each.text}</Link></li>)}</ul>}
      <p>{job.earliest_start ? `Kan starta tidigast ${job.earliest_start === board.today ? "idag" : job.earliest_start}.` : `Tidigaste start går inte att säga. ${job.missing_facts.length === 1 ? "En uppgift saknas" : `${job.missing_facts.length} uppgifter saknas`}.`}</p>
      {planner && (
        <div className="addon-fields">
          <input type="date" aria-label={`Datum för order ${job.order_number}`} value={job.planned_date ?? ""} disabled={action.busy} onChange={(event) => change({ planned_date: event.target.value || null })} />
          <select aria-label={`Tekniker för order ${job.order_number}`} value={job.assigned_to ?? ""} disabled={action.busy} onChange={(event) => change({ assigned_to: event.target.value || null })}>
            <option value="">Ingen tekniker</option>
            {board.technicians.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
          </select>
        </div>
      )}
    </article>
  );
}

export function PlanningBoard({ role }: { role: UserRole }) {
  const { data: board, waiting } = useAddon<Board>("/board");
  const action = useAction();
  const [search, setSearch] = useState("");
  const [tomorrow, setTomorrow] = useState(false);
  const [over, setOver] = useState("");
  const planner = can(role, "manage_work_orders");
  if (!board) return <Page title="Planeringstavla">{waiting}</Page>;
  const jobs = boardJobs(board, search, tomorrow);
  const drop = (id: string, date: string | null) => {
    const job = board.jobs.find((each) => each.id === id);
    if (job && job.planned_date !== date)
      void action.run((request) => request(`/workshop/work-orders/${id}`, { method: "PATCH", body: JSON.stringify({ planned_date: date }) }), `Order ${job.order_number} är flyttad.`);
  };
  return (
    <Page wide title="Planeringstavla" lead="Bygger på planerat material, saldon, restorder, leveransdatum och bemanning. Ett datum som ingen har angett gissas aldrig.">
      <div className="addon-head">
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Order, kund, maskin eller serienummer" aria-label="Sök order" />
        <div className="addon-tabs"><button type="button" aria-pressed={tomorrow} onClick={() => setTomorrow(!tomorrow)}>Vilka jobb riskerar att bli sena i morgon?</button></div>
      </div>
      {action.result}
      {tomorrow && <p className="job-note" role="status">{jobs.length === 0 ? "Inget av morgondagens jobb har ett känt hinder." : `${jobs.length} av morgondagens jobb riskerar att bli ${jobs.length === 1 ? "sent" : "sena"}. Källan till varje hinder kan öppnas.`}</p>}
      {jobs.length === 0 && !tomorrow ? <Empty>{search ? "Ingen order stämmer med sökningen." : "Inga öppna ordrar."}</Empty> : (
        <div className="addon-board">
          {boardColumns(board).map((column) => {
            const mine = jobs.filter((job) => columnOf(job, board) === column.key);
            if (mine.length === 0 && (search || tomorrow)) return null;
            const droppable = planner && column.drop;
            return (
              <section
                key={column.key} className={`addon-column${over === column.key ? " over" : ""}`} aria-label={column.title}
                onDragOver={(event) => { if (droppable) { event.preventDefault(); setOver(column.key); } }}
                onDragLeave={() => setOver("")}
                onDrop={(event) => { event.preventDefault(); setOver(""); if (droppable) drop(event.dataTransfer.getData("text/plain"), column.date); }}
              >
                <h2>{column.title} ({mine.length})</h2>
                {mine.map((job) => <JobCard key={job.id} job={job} board={board} role={role} action={action} />)}
              </section>
            );
          })}
        </div>
      )}
      {planner && <p className="addon-muted">Dra ett kort till Idag, I morgon eller Utan datum, eller välj datum på kortet. Hela veckan finns i <Link to={PATHS.schedule}>Schema</Link>.</p>}
    </Page>
  );
}
