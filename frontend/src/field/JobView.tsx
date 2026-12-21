import { useEffect, useRef, useState } from "react";
import { ChevronLeft, FileText, MapPin, Mic, Minus, Phone, Plus } from "lucide-react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest, LotLine, PartWithdrawal, StockLocation, WorkshopUser } from "../shared/types";
import { ApiError } from "../api/errors";
import { isQueued } from "../api/client";
import { useQueuedFor, useReloadWhenDelivered } from "../offline/OfflineContext";
import { projectJob } from "../offline/projection";
import type { QueueEntry } from "../offline/queue";
import { formatLots, lotsToReturn, todayIso, trackingOf } from "../shared/lots";
import type { Gs1 } from "../shared/gs1";
import LotPrompt, { type LotQuestion } from "./LotPrompt";
import { KIND_LABELS, balanceAt, locationForTaking, locationLabel, vehicleOf } from "../shared/locations";
import { can } from "../shared/roles";
import { buildUserDirectory, EMPTY_USER_DIRECTORY, formatDateTime, personName, userLabel, type UserDirectory } from "../shared/utils";
import JobClock from "./JobClock";
import JobCharges from "./JobCharges";
import JobPhotos from "./JobPhotos";
import MachineHistory from "./MachineHistory";
import PartAdder from "./PartAdder";
import LineAmount from "./LineAmount";
import BillingPanel from "../office/BillingPanel";
import OrderEditor from "../office/OrderEditor";
import PlannedParts from "../office/PlannedParts";
import DownloadButton from "../shared/DownloadButton";
import EmailDocument from "../shared/EmailDocument";
import { emailOptions } from "../shared/emailLogic";
import { formatQuantity, roundQuantity } from "../shared/quantities";
import {
  CHARGE_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  STATUS_LABELS,
  elapsedSeconds,
  formatCharge,
  formatMoney,
  isClosed,
  mapsHref,
  plannedText,
  telHref,
} from "../shared/jobLogic";
import type {
  ChargeKind,
  Customer,
  JobCharge,
  JobDetail,
  JobLine,
  JobPhoto,
  Machine,
  Person,
  PhotoKind,
  Priority,
  StockPart,
} from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  jobId: string;
  parts: StockPart[];
  // Where material is taken from: the user's van, else the part's shelf.
  locations: StockLocation[];
  onBack: () => void;
  // Text on the back button: where it leads.
  backLabel?: string;
  // Who the office can give the job to; leave out to hide the choice.
  technicians?: Person[];
  // The machines the office can move the job to; leave out to hide it.
  machines?: Machine[];
  customers?: Customer[];
  // Stock or the job list changed: the parent reloads them.
  onChanged: () => void;
};

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> & { length: number }; resultIndex: number }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

// Said when a change is kept on the phone because there is no connection.
const QUEUED_NOTICE = "Sparat på telefonen. Skickas när du har täckning.";

// The text of the last work text waiting on the phone, if any.
function queuedText(entries: QueueEntry[]): string | null {
  let latest: string | null = null;
  for (const entry of entries) {
    if (entry.state !== "pending" || entry.body.kind !== "json") continue;
    const body = entry.body.json as { work_text?: unknown };
    if ((entry.kind === "text" || entry.kind === "complete") && typeof body.work_text === "string") latest = body.work_text;
  }
  return latest;
}

function speechRecognition(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => SpeechRecognitionLike) | null;
}

// The work order as the technician sees it on site: who and where, the
// machine card, the clock, the material and the text for the invoice.
function JobView({
  apiRequest,
  currentUser,
  jobId,
  parts,
  locations,
  onBack,
  backLabel = "Mina jobb",
  technicians,
  machines,
  customers,
  onChanged,
}: Props) {
  // The server's last answer; what is shown adds the changes that wait on
  // the phone (projectJob).
  const [serverDetail, setDetail] = useState<JobDetail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [listening, setListening] = useState(false);
  // Which serial numbers (or which batch) the technician takes.
  const [lotQuestion, setLotQuestion] = useState<LotQuestion | null>(null);
  // Where material is taken from; "" leaves it to the backend (the van,
  // else the part's shelf).
  const [takeFrom, setTakeFrom] = useState("");
  const [changingSource, setChangingSource] = useState(false);
  const [directory, setDirectory] = useState<UserDirectory>(EMPTY_USER_DIRECTORY);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  // The text the next save starts from: the server's, then each text sent
  // or kept on the phone. The server keeps both texts when it differs.
  const basedOn = useRef<string>("");
  const queued = useQueuedFor(jobId);
  const queuedRef = useRef(queued);
  useEffect(() => {
    queuedRef.current = queued;
  });
  const projected = serverDetail ? projectJob(serverDetail, queued, parts, currentUser.id) : null;
  const detail = projected?.detail ?? null;

  // The office plans and closes jobs; people in the field work them.
  const isOffice = can(currentUser.role, "manage_work_orders");
  const canWork = can(currentUser.role, "work_on_jobs");
  const canInvoice = can(currentUser.role, "invoice");

  async function load() {
    const data = (await apiRequest(`/workshop/work-orders/${jobId}`)) as JobDetail;
    setDetail(data);
    return data;
  }

  // Open the job. The clock does not start until the technician presses
  // Påbörja. Runs once per job (the parent also gives each job its own key).
  useEffect(() => {
    let cancelled = false;
    (apiRequest(`/workshop/work-orders/${jobId}`) as Promise<JobDetail>)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        const start = queuedText(queuedRef.current) ?? data.work_order.work_text ?? "";
        basedOn.current = start;
        setText(start);
      })
      .catch((err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta arbetsordern."));
      });
    return () => {
      cancelled = true;
    };
  }, [apiRequest, jobId]);

  // Who worked, drove and took the photos; without it they show as
  // "Okänd användare", and the job still works.
  useEffect(() => {
    let cancelled = false;
    (apiRequest("/workshop/users") as Promise<Person[]>)
      .then((users) => {
        if (!cancelled) setDirectory(buildUserDirectory(users));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);

  const running = Boolean(detail?.work_order.timer_started_at);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  // Changes kept on the phone have reached the server: show its answer.
  useReloadWhenDelivered(jobId, () => {
    void load().catch(() => undefined);
  });

  // `success` may read the answer, e.g. where a withdrawal was taken from.
  // True when the action went through.
  async function act(
    run: () => Promise<unknown>,
    fallback: string,
    success?: string | ((result: unknown) => string),
  ): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await run();
      await load();
      onChanged();
      if (isQueued(result)) {
        setLotQuestion(null);
        setNotice(QUEUED_NOTICE);
      } else if (success) {
        setNotice(typeof success === "string" ? success : success(result));
      }
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, fallback));
      await load().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Saves the technician's text, with the text it was written from and
  // when, so that a text written by someone else meanwhile is not lost:
  // the later one wins and the server keeps the other as a version.
  async function saveText(value: string) {
    const from = basedOn.current;
    basedOn.current = value;
    const result = await apiRequest(`/workshop/work-orders/${jobId}`, {
      method: "PATCH",
      queue: true,
      body: JSON.stringify({
        work_text: value,
        work_text_based_on: from,
        work_text_edited_at: new Date().toISOString(),
      }),
    });
    if (isQueued(result)) return;
    const saved = (result as { work_text: string | null }).work_text ?? "";
    if (saved !== value) {
      // A later text from someone else won; this one is kept as a version.
      basedOn.current = saved;
      setText(saved);
      setNotice("Någon annan ändrade texten senare. Din text finns under Tidigare versioner av texten.");
      await load().catch(() => undefined);
    }
  }

  function saveTextSoon(value: string) {
    setText(value);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveText(value).catch((err) => setError(workshopErrorMessage(err, "Texten kunde inte sparas.")));
    }, 800);
  }

  function toggleDictation() {
    const Recognition = speechRecognition();
    if (!Recognition) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const r = new Recognition();
    r.lang = "sv-SE";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (event) => {
      let added = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        added += event.results[i]?.[0]?.transcript ?? "";
      }
      setText((previous) => {
        const next = `${previous.trimEnd()}${previous.trim() ? " " : ""}${added.trim()}`;
        saveTextSoon(next);
        return next;
      });
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    recognition.current = r;
    r.start();
    setListening(true);
  }

  if (error && !detail) {
    return (
      <div className="job-page">
        <button type="button" className="button ghost" onClick={onBack}>
          <ChevronLeft size={18} /> Tillbaka
        </button>
        <p className="job-error">{error}</p>
      </div>
    );
  }
  if (!detail || !projected) return <div className="job-page"><p className="job-note">Hämtar arbetsordern...</p></div>;

  const job = detail.work_order;
  const closed = isClosed(job.status);
  const mine = job.assigned_to === null || job.assigned_to === currentUser.id;
  const mayWork = canWork && (isOffice || mine) && !closed;
  // Travel and photos: whoever works on the job, and the office, which
  // corrects them before invoicing. Travel until the job is completed; a
  // photo of the finished work may still be added until it is invoiced.
  const mayEditExtras = isOffice || (canWork && mine);
  const mayCharge = mayEditExtras && !closed;
  const mayPhotograph = mayEditExtras && job.status !== "invoiced";
  // The office corrects the text the customer reads until it is invoiced.
  const textAdjustable = isOffice && job.status === "completed";
  const planned = plannedText(job, todayIso());
  const seconds = elapsedSeconds(job, now);
  const machine = detail.machine;
  const customer = detail.customer;
  const jobPath = `/workshop/work-orders/${job.id}`;

  // Where a withdrawal is taken from when nothing is chosen, as the backend
  // decides it: the user's van, else the part's shelf.
  const placeName = (locationId: string) => {
    const location = locations.find((item) => item.id === locationId);
    if (!location) return "lagret";
    return location.kind === "vehicle" ? location.name : locationLabel(location);
  };
  const sourceOf = (part: StockPart) =>
    takeFrom ? locations.find((item) => item.id === takeFrom) ?? null : locationForTaking(locations, part, currentUser.id);
  const takenFrom = (part: StockPart) => {
    const location = sourceOf(part);
    if (!location) return null;
    const label = location.kind === "vehicle" ? KIND_LABELS.vehicle : locationLabel(location);
    return { label, quantity: balanceAt(part, location.id) };
  };
  const van = vehicleOf(locations, currentUser.id);
  const activeLocations = locations.filter((item) => !item.archived_at);

  // The location chosen under "Ta material från" is sent; with none chosen
  // the backend takes it from the van or the shelf. Batches go first
  // expired first. Serial numbers are asked for (unless a GS1 code named
  // one); a batch only when none can be picked there.
  const takeLots = (part: StockPart, quantity: number, lots: LotLine[] | null) =>
    act(
      async () => {
        try {
          return await apiRequest("/workshop/withdrawals", {
            method: "POST",
            queue: true,
            body: JSON.stringify({
              part_id: part.id,
              work_order_id: job.id,
              quantity,
              lots,
              location_id: takeFrom || null,
            }),
          });
        } catch (err) {
          // No batch within its best-before date where it is taken from.
          const batchNeeded =
            err instanceof ApiError &&
            typeof err.detail === "string" &&
            err.detail.startsWith("Give the batch number:");
          if (batchNeeded && lots === null) {
            setLotQuestion({ part, quantity, kind: "batch", locationId: sourceOf(part)?.id ?? null });
          }
          throw err;
        }
      },
      "Artikeln kunde inte läggas till.",
      (result) => {
        const taken = result as PartWithdrawal;
        const short = (taken.shortfall ?? 0) > 0;
        const named = taken.lots && taken.lots.length > 0 ? ` (${formatLots(taken.lots, trackingOf(part))})` : "";
        setLotQuestion(null);
        return (
          `${formatQuantity(quantity, part.unit)} ${part.name}${named} tillagd från ${placeName(taken.location_id)}` +
          (short ? ". Saldot där räckte inte, platsen är flaggad för inventering." : ".")
        );
      },
    );

  const withdraw = (part: StockPart, quantity = 1, gs1?: Gs1) => {
    const tracking = trackingOf(part);
    if (tracking === "serial") {
      if (gs1?.serial) return takeLots(part, 1, [{ number: gs1.serial, quantity: 1 }]);
      setLotQuestion({ part, quantity, kind: "serial", locationId: sourceOf(part)?.id ?? null });
      return Promise.resolve();
    }
    const lots = tracking === "batch" && gs1?.batch ? [{ number: gs1.batch, quantity }] : null;
    return takeLots(part, quantity, lots);
  };

  const wholeUnits = (line: JobLine) =>
    parts.find((part) => part.id === line.part_id)?.whole_units ?? true;

  // A part sold in decimals: the new total on the order, as typed.
  const setTotal = (line: JobLine, total: number) => {
    const difference = roundQuantity(total - line.quantity);
    const part = parts.find((p) => p.id === line.part_id);
    if (difference > 0 && part) return withdraw(part, difference);
    if (difference < 0) return giveBack(line, -difference);
    return Promise.resolve();
  };

  // Batches and serial numbers go back as they came onto the order.
  const giveBack = (line: JobLine, quantity: number) =>
    act(
      () =>
        apiRequest("/workshop/returns", {
          method: "POST",
          queue: true,
          body: JSON.stringify({
            part_id: line.part_id,
            work_order_id: job.id,
            quantity,
            lots: line.lots && line.lots.length > 0 ? lotsToReturn(line.lots, quantity) : null,
          }),
        }),
      "Artikeln kunde inte tas bort.",
    );

  return (
    <div className="job-page">
      <button type="button" className="button ghost back" onClick={onBack}>
        <ChevronLeft size={18} /> {backLabel}
      </button>

      <section className="job-card slip">
        <div className="job-row spread">
          <span className="job-muted">Arbetsorder {job.order_number}</span>
          {job.status !== "open" && <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span>}
        </div>
        <h1 className="job-customer">{customer?.name ?? "Ingen kund angiven"}</h1>
        {customer?.phone && (
          <a className="contact-link" href={telHref(customer.phone)}>
            <Phone size={18} /> {customer.phone}
          </a>
        )}
        {customer?.address && (
          <a className="contact-link" href={mapsHref(customer.address)} target="_blank" rel="noreferrer">
            <MapPin size={18} /> {customer.address}
          </a>
        )}

        {machine && (
          <div className="machine-card">
            <div className="job-row spread">
              <strong>{machine.machine_number}</strong>
              <span className="job-muted">
                {[machine.year, machine.registration_number].filter(Boolean).join(" · ")}
              </span>
            </div>
            <div>{machine.model}</div>
            <MachineHistory
              apiRequest={apiRequest}
              history={detail.machine_history}
              currentUser={currentUser}
              directory={directory}
            />
          </div>
        )}

        {job.description && (
          <p className="job-task">
            <strong>Uppdrag:</strong> {job.description}
          </p>
        )}
        {job.customer_reference && (
          <p className="job-task">
            <strong>Er referens:</strong> {job.customer_reference}
          </p>
        )}

        {(job.planned_date || job.priority !== "normal") && (
          <p className="job-plan">
            {job.priority !== "normal" && (
              <span className={`priority-pill ${job.priority}`}>{PRIORITY_LABELS[job.priority]}</span>
            )}
            {planned && <span className={planned.late ? "job-late" : "job-muted"}>{planned.text}</span>}
          </p>
        )}

        {isOffice && !closed && (
          <div className="job-row">
            <label className="job-field grow">
              <span>Prioritet</span>
              <select
                value={job.priority}
                disabled={busy}
                onChange={(event) =>
                  act(
                    () => apiRequest(jobPath, {
                      method: "PATCH",
                      body: JSON.stringify({ priority: event.target.value as Priority }),
                    }),
                    "Kunde inte ändra prioriteten.",
                    "Prioriteten är ändrad.",
                  )
                }
              >
                {PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {PRIORITY_LABELS[priority]}
                  </option>
                ))}
              </select>
            </label>
            <label className="job-field grow">
              <span>Planerad dag</span>
              <input
                type="date"
                value={job.planned_date ?? ""}
                disabled={busy}
                onChange={(event) =>
                  act(
                    () => apiRequest(jobPath, {
                      method: "PATCH",
                      body: JSON.stringify({ planned_date: event.target.value || null }),
                    }),
                    "Kunde inte ändra dagen.",
                    event.target.value ? "Dagen är ändrad." : "Jobbet har ingen planerad dag.",
                  )
                }
              />
            </label>
          </div>
        )}

        {isOffice && technicians && !closed && (
          <label className="job-field">
            <span>Tekniker</span>
            <select
              value={job.assigned_to ?? ""}
              disabled={busy}
              onChange={(event) =>
                act(
                  () =>
                    apiRequest(`/workshop/work-orders/${job.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ assigned_to: event.target.value || null }),
                    }),
                  "Kunde inte byta tekniker.",
                  "Teknikern är ändrad.",
                )
              }
            >
              <option value="">Ej tilldelad (ledigt jobb)</option>
              {technicians.map((person) => (
                <option key={person.id} value={person.id}>
                  {personName(person.email)}
                </option>
              ))}
            </select>
          </label>
        )}

        {isOffice && !closed && (
          <OrderEditor
            key={`${job.description ?? ""}|${job.machine_id ?? ""}|${job.customer_reference ?? ""}`}
            job={job}
            machines={machines}
            customers={customers}
            busy={busy}
            onSave={(body) =>
              act(
                () => apiRequest(jobPath, { method: "PATCH", body: JSON.stringify(body) }),
                "Kunde inte spara ändringen.",
                "Arbetsordern är ändrad.",
              )
            }
          />
        )}
        {!closed && <PlannedParts jobId={job.id} parts={parts} mayEdit={isOffice} />}
      </section>

      {(error || notice) && (
        <p className={error ? "job-error" : "job-success"} role="status">
          {error || notice}
        </p>
      )}

      <JobClock
        job={job}
        sessions={detail.sessions}
        seconds={seconds}
        closed={closed}
        mayWork={mayWork}
        busy={busy}
        currentUser={currentUser}
        directory={directory}
        onStart={() => void act(() => apiRequest(`${jobPath}/start`, { method: "POST", queue: true }), "Kunde inte starta klockan.")}
        onPause={() => void act(() => apiRequest(`${jobPath}/pause`, { method: "POST", queue: true }), "Kunde inte pausa.")}
      />
      {projected.pendingClock && (
        <p className="job-note">
          <span className="pending-tag">Väntar på täckning</span> Klockan är sparad på telefonen med rätt tider.
        </p>
      )}

      <section className="job-card">
        <h2>Artiklar</h2>
        {mayWork && (
          <>
            {/* The van is right for nearly every part, so the choice is
                folded away until someone wants another place. */}
            {changingSource || takeFrom ? (
              <label className="job-field">
                <span>Ta material från</span>
                <select value={takeFrom} disabled={busy} onChange={(event) => setTakeFrom(event.target.value)}>
                  <option value="">{van ? `${van.name} (din bil)` : "Artikelns hylla i lagret"}</option>
                  {activeLocations
                    .filter((location) => location.id !== van?.id && location.kind !== "warehouse" && location.kind !== "zone")
                    .map((location) => (
                      <option key={location.id} value={location.id}>
                        {location.kind === "vehicle" ? location.name : locationLabel(location)}
                      </option>
                    ))}
                </select>
              </label>
            ) : (
              <p className="job-note">
                Tas från {van ? `${van.name} (din bil)` : "artikelns hylla i lagret"} ·{" "}
                <button type="button" className="link-button" onClick={() => setChangingSource(true)}>
                  Byt
                </button>
              </p>
            )}
            <PartAdder parts={parts} onPick={withdraw} busy={busy} where={takenFrom} />
            {lotQuestion && (
              <LotPrompt
                key={`${lotQuestion.part.id}-${lotQuestion.kind}`}
                question={lotQuestion}
                apiRequest={apiRequest}
                busy={busy}
                onTake={(lots, quantity) => void takeLots(lotQuestion.part, quantity, lots)}
                onCancel={() => setLotQuestion(null)}
              />
            )}
          </>
        )}
        {detail.lines.length === 0 ? (
          <p className="job-note">Inga artiklar på ordern ännu.</p>
        ) : (
          <ul className="lines">
            {detail.lines.map((line) => (
              <li key={line.part_id}>
                <div className="line-name">
                  <strong>{line.name}</strong>
                  {projected.pendingParts.has(line.part_id) && <span className="pending-tag">Väntar på täckning</span>}
                  <small>
                    {line.article_number}
                    {line.location ? ` · hylla ${line.location}` : ""} · {formatMoney(line.unit_price)}/{line.unit}
                  </small>
                  {line.lots && line.lots.length > 0 && (
                    <small className="line-lots">
                      {formatLots(
                        line.lots,
                        trackingOf(parts.find((part) => part.id === line.part_id)),
                      )}
                    </small>
                  )}
                </div>
                <div className="line-qty">
                  {mayWork && !wholeUnits(line) ? (
                    <LineAmount line={line} busy={busy} onSave={(total) => void setTotal(line, total)} />
                  ) : mayWork ? (
                    <>
                      <button type="button" className="icon-button" aria-label="Ta bort en" disabled={busy}
                        onClick={() => giveBack(line, 1)}>
                        <Minus size={18} />
                      </button>
                      <span>{line.quantity}</span>
                      <button type="button" className="icon-button" aria-label="Lägg till en" disabled={busy}
                        onClick={() => {
                          const part = parts.find((p) => p.id === line.part_id);
                          if (part) void withdraw(part);
                        }}>
                        <Plus size={18} />
                      </button>
                    </>
                  ) : (
                    <span>{formatQuantity(line.quantity, line.unit)}</span>
                  )}
                </div>
                <div className="line-amount">{formatMoney(line.amount)}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="job-card">
        <div className="job-row spread">
          <h2>Utfört arbete</h2>
          {mayWork && speechRecognition() && (
            <button type="button" className={`button ${listening ? "primary" : "secondary"}`} onClick={toggleDictation}>
              <Mic size={18} /> {listening ? "Sluta diktera" : "Diktera"}
            </button>
          )}
        </div>
        <textarea
          className="work-text"
          rows={5}
          value={text}
          readOnly={!mayWork && !textAdjustable}
          onChange={(event) => (mayWork ? saveTextSoon(event.target.value) : setText(event.target.value))}
          placeholder="T.ex. bytt bromsskivor och belägg fram, fyllt på bromsvätska, provkört."
        />
        {mayWork && (
          <p className="job-note">
            {projected.pendingText && <span className="pending-tag">Väntar på täckning</span>} Texten sparas automatiskt och
            följer med till fakturan.
          </p>
        )}
        {detail.text_versions.length > 0 && (
          <details className="text-versions">
            <summary>Tidigare versioner av texten ({detail.text_versions.length})</summary>
            <p className="job-note">
              Texter som skrevs samtidigt som en annan. Den som skrevs sist gäller; de här sparas så att inget försvinner.
            </p>
            <ul>
              {detail.text_versions.map((version) => (
                <li key={version.id}>
                  <small className="job-muted">
                    {version.written_by ? userLabel(version.written_by, currentUser, directory) : "Okänd"} ·{" "}
                    {formatDateTime(version.written_at)}
                  </small>
                  <p>{version.text}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
        {textAdjustable && (
          <>
            <p className="job-note">Texten kunden läser på fakturan. Ändringar sparas i ändringsloggen.</p>
            <div className="job-row">
              <button
                type="button"
                className="button secondary"
                disabled={busy || text === (job.work_text ?? "")}
                onClick={() =>
                  act(
                    () => apiRequest(jobPath, { method: "PATCH", body: JSON.stringify({ work_text: text }) }),
                    "Texten kunde inte sparas.",
                    "Texten är ändrad. Ändringen är loggad.",
                  )
                }
              >
                Spara text
              </button>
              {text !== (job.work_text ?? "") && (
                <button type="button" className="button ghost" onClick={() => setText(job.work_text ?? "")}>
                  Ångra
                </button>
              )}
            </div>
          </>
        )}
      </section>

      <JobCharges
        charges={detail.charges}
        pendingIds={projected.pendingCharges}
        mayAdd={mayCharge}
        mayRemoveAny={isOffice}
        busy={busy}
        currentUser={currentUser}
        directory={directory}
        onAdd={(kind: ChargeKind, quantity: number, note: string | null) =>
          act(
            () => apiRequest(`${jobPath}/charges`, { method: "POST", queue: true, body: JSON.stringify({ kind, quantity, note }) }),
            "Kunde inte lägga till raden.",
            `${CHARGE_LABELS[kind]} ${formatCharge(kind, quantity)} är tillagd.`,
          )
        }
        onRemove={(charge: JobCharge) =>
          void act(
            () => apiRequest(`${jobPath}/charges/${charge.id}`, { method: "DELETE" }),
            "Kunde inte ta bort raden.",
            `${CHARGE_LABELS[charge.kind]} är borttagen.`,
          )
        }
      />

      <JobPhotos
        apiRequest={apiRequest}
        photos={detail.photos}
        pending={projected.pendingPhotos}
        mayAdd={mayPhotograph}
        mayRemoveAny={isOffice}
        busy={busy}
        currentUser={currentUser}
        directory={directory}
        onAdd={(file: File, kind: PhotoKind, caption: string | null) => {
          const form = new FormData();
          form.append("file", file);
          form.append("kind", kind);
          if (caption) form.append("caption", caption);
          return act(
            () => apiRequest(`${jobPath}/photos`, { method: "POST", queue: true, body: form }),
            "Bilden kunde inte sparas.",
            "Bilden är sparad.",
          );
        }}
        onRemove={(photo: JobPhoto) =>
          void act(
            () => apiRequest(`${jobPath}/photos/${photo.id}`, { method: "DELETE" }),
            "Kunde inte ta bort bilden.",
            "Bilden är borttagen.",
          )
        }
      />

      {mayWork && (
        <button
          type="button"
          className="button primary huge"
          disabled={busy}
          onClick={() => {
            window.clearTimeout(saveTimer.current);
            void act(
              async () => {
                // The text first, as any save, so a text written by someone
                // else meanwhile is kept; then the press of Klar.
                if (text !== basedOn.current) await saveText(text);
                return apiRequest(`/workshop/work-orders/${job.id}/complete`, { method: "POST", queue: true, body: JSON.stringify({}) });
              },
              "Kunde inte avsluta arbetsordern.",
              "Klart! Ordern ligger nu hos kontoret för fakturering.",
            );
          }}
        >
          Klar – skicka till fakturering
        </button>
      )}

      {closed && !projected.pendingClock && (
        <BillingPanel
          apiRequest={apiRequest}
          detail={detail}
          busy={busy}
          isOffice={isOffice}
          canInvoice={canInvoice}
          currentUser={currentUser}
          directory={directory}
          act={act}
          onCopied={(copied) => {
            setError(copied ? "" : "Kunde inte kopiera. Markera texten och kopiera själv.");
            setNotice(copied ? "Underlaget är kopierat. Klistra in det i faktureringen." : "");
          }}
        />
      )}

      {/* The customer's copy: what was done, the time and the material, no
          prices; the technician's job sheet; and both by e-mail. */}
      <div className="job-actions">
        <DownloadButton
          className="button secondary"
          fetchFile={() => apiRequest(`${jobPath}/service-report.pdf`)}
          fileName={`servicerapport-${job.order_number}.pdf`}
        >
          <FileText size={18} /> Servicerapport (PDF)
        </DownloadButton>
        {isOffice && !closed && (
          <DownloadButton
            className="button secondary"
            fetchFile={() => apiRequest(`${jobPath}/job-sheet.pdf`)}
            fileName={`arbetsorder-${job.order_number}.pdf`}
          >
            <FileText size={18} /> Arbetsorder till tekniker (PDF)
          </DownloadButton>
        )}
        <EmailDocument
          apiRequest={apiRequest}
          jobPath={jobPath}
          orderNumber={job.order_number}
          options={emailOptions({
            status: job.status,
            mayWork: canWork || isOffice,
            isOffice,
            canInvoice,
            customerEmail: customer?.email ?? "",
            technicianEmail: technicians?.find((person) => person.id === job.assigned_to)?.email ?? "",
          })}
          customer={customer ? { name: customer.name, email: customer.email ?? "" } : null}
          me={currentUser.email ? { id: currentUser.id, email: currentUser.email } : null}
        />
      </div>
    </div>
  );
}

export default JobView;
