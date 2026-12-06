import { Pause, Play } from "lucide-react";
import { userLabel, type UserDirectory } from "../shared/utils";
import type { WorkshopUser } from "../shared/types";
import { billableHours, formatClock, formatHours } from "../shared/jobLogic";
import type { Job, WorkSession } from "../shared/jobTypes";

type Props = {
  job: Job;
  sessions: WorkSession[];
  // Seconds worked up to now, the running session included.
  seconds: number;
  closed: boolean;
  mayWork: boolean;
  busy: boolean;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  onStart: () => void;
  onPause: () => void;
};

const time = (iso: string) => new Date(iso).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { weekday: "short", day: "numeric", month: "short" });

// The clock runs only after Påbörja. Every stretch of work from Påbörja
// (or Fortsätt) to Pausa or Klar is a session of its own, so a job paused
// over several days adds up exactly.
function JobClock({ job, sessions, seconds, closed, mayWork, busy, currentUser, directory, onStart, onPause }: Props) {
  const running = Boolean(job.timer_started_at);
  return (
    <section className="job-card clock-card">
      <div className="clock-main">
        <div>
          <div className="job-muted">Arbetstid</div>
          <div className={`clock ${running ? "running" : ""}`}>{formatClock(seconds)}</div>
          <div className="job-muted">
            {closed
              ? `${formatHours(job.billed_hours)} debiteras`
              : `Debiteras ${formatHours(billableHours(seconds))} (per påbörjad kvart)`}
          </div>
        </div>
        {mayWork &&
          (running ? (
            <button type="button" className="button secondary big-round" disabled={busy} onClick={onPause}>
              <Pause size={22} /> Pausa
            </button>
          ) : (
            <button type="button" className="button primary big-round" disabled={busy} onClick={onStart}>
              <Play size={22} /> {sessions.length > 0 ? "Fortsätt" : "Påbörja"}
            </button>
          ))}
      </div>
      {!running && sessions.length === 0 && mayWork && (
        <p className="job-note">Klockan startar när du trycker på Påbörja.</p>
      )}
      {sessions.length > 0 && (
        <details className="sessions">
          <summary>Arbetspass ({sessions.length})</summary>
          <ul>
            {sessions.map((session) => (
              <li key={session.id}>
                {session.started_at ? (
                  <span>
                    {day(session.started_at)} {time(session.started_at)}–
                    {session.ended_at ? time(session.ended_at) : "pågår"}
                    {session.ended_at && day(session.ended_at) !== day(session.started_at)
                      ? ` (${day(session.ended_at)})`
                      : ""}
                  </span>
                ) : (
                  <span>Tid före arbetspass</span>
                )}
                <span className="job-muted">
                  {formatClock(session.seconds)}
                  {session.user_id ? ` · ${userLabel(session.user_id, currentUser, directory)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export default JobClock;
