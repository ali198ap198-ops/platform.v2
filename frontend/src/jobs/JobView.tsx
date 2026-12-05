import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, ChevronLeft, Copy, MapPin, Mic, Minus, Pause, Phone, Play, Plus, RotateCcw } from "lucide-react";
import { workshopErrorMessage } from "../workshop/messages";
import type { ApiRequest, LotLine, PartWithdrawal, StockLocation, WorkshopUser } from "../workshop/types";
import { ApiError } from "../api";
import { formatLots, lotsToReturn, trackingOf } from "../workshop/lots";
import type { Gs1 } from "../workshop/gs1";
import LotPrompt, { type LotQuestion } from "./LotPrompt";
import { KIND_LABELS, balanceAt, locationForTaking, locationLabel, vehicleOf } from "../workshop/locations";
import { can, worksInTheField } from "../roles";
import PartAdder from "./PartAdder";
import LineAmount from "./LineAmount";
import { formatQuantity, roundQuantity } from "../workshop/quantities";
import {
  STATUS_LABELS,
  billableHours,
  elapsedSeconds,
  formatClock,
  formatHours,
  formatMoney,
  invoiceText,
  isClosed,
  mapsHref,
  telHref,
} from "./jobLogic";
import type { JobDetail, JobLine, Person, StockPart } from "./types";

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
  onChanged,
}: Props) {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [listening, setListening] = useState(false);
  const [hoursInput, setHoursInput] = useState("");
  // Which serial numbers (or which batch) the technician takes.
  const [lotQuestion, setLotQuestion] = useState<LotQuestion | null>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const startedOnce = useRef(false);

  // The office plans and closes jobs; people in the field work them.
  const isOffice = can(currentUser.role, "manage_work_orders");
  const canWork = can(currentUser.role, "work_on_jobs");
  const canInvoice = can(currentUser.role, "invoice");

  async function load() {
    const data = (await apiRequest(`/workshop/work-orders/${jobId}`)) as JobDetail;
    setDetail(data);
    return data;
  }

  // The parent's callback, read when it is needed so that the effect below
  // does not start again each time the parent renders.
  const notifyChanged = useEffectEvent(() => onChanged());

  // Open the job; a technician opening a new job of theirs (or a free one)
  // starts the clock right away. Runs once per job (the parent also gives
  // each job its own key).
  useEffect(() => {
    let cancelled = false;
    const path = `/workshop/work-orders/${jobId}`;
    (apiRequest(path) as Promise<JobDetail>)
      .then(async (data) => {
        if (cancelled) return;
        setDetail(data);
        setText(data.work_order.work_text ?? "");
        setHoursInput(data.work_order.billed_hours ?? "");
        const job = data.work_order;
        const mineOrFree = job.assigned_to === null || job.assigned_to === currentUser.id;
        if (
          !startedOnce.current &&
          worksInTheField(currentUser.role) &&
          job.status === "open" &&
          mineOrFree
        ) {
          startedOnce.current = true;
          await apiRequest(`${path}/start`, { method: "POST" });
          const started = (await apiRequest(path)) as JobDetail;
          if (cancelled) return;
          setDetail(started);
          notifyChanged();
        }
      })
      .catch((err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta arbetsordern."));
      });
    return () => {
      cancelled = true;
    };
  }, [apiRequest, jobId, currentUser.id, currentUser.role]);

  const running = Boolean(detail?.work_order.timer_started_at);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  // `success` may read the answer, e.g. where a withdrawal was taken from.
  async function act(
    run: () => Promise<unknown>,
    fallback: string,
    success?: string | ((result: unknown) => string),
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await run();
      const data = await load();
      setHoursInput(data.work_order.billed_hours ?? "");
      onChanged();
      if (success) setNotice(typeof success === "string" ? success : success(result));
    } catch (err) {
      setError(workshopErrorMessage(err, fallback));
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  function saveTextSoon(value: string) {
    setText(value);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      apiRequest(`/workshop/work-orders/${jobId}`, {
        method: "PATCH",
        body: JSON.stringify({ work_text: value }),
      }).catch((err) => setError(workshopErrorMessage(err, "Texten kunde inte sparas.")));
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
        added += event.results[i][0].transcript;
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
  if (!detail) return <div className="job-page"><p className="job-note">Hämtar arbetsordern...</p></div>;

  const job = detail.work_order;
  const closed = isClosed(job.status);
  const mine = job.assigned_to === null || job.assigned_to === currentUser.id;
  const mayWork = canWork && (isOffice || mine) && !closed;
  const seconds = elapsedSeconds(job, now);
  const machine = detail.machine;
  const customer = detail.customer;

  // Where a withdrawal is taken from when nothing is chosen, as the backend
  // decides it: the user's van, else the part's shelf.
  const placeName = (locationId: string) => {
    const location = locations.find((item) => item.id === locationId);
    if (!location) return "lagret";
    return location.kind === "vehicle" ? location.name : locationLabel(location);
  };
  const takenFrom = (part: StockPart) => {
    const location = locationForTaking(locations, part, currentUser.id);
    if (!location) return null;
    const label = location.kind === "vehicle" ? KIND_LABELS.vehicle : locationLabel(location);
    return { label, quantity: balanceAt(part, location.id) };
  };
  const van = vehicleOf(locations, currentUser.id);

  // No location is sent: the backend takes it from the van or the shelf,
  // and batches first expired first. Serial numbers are asked for (unless
  // a GS1 code named one); a batch only when none can be picked there.
  const takeLots = (part: StockPart, quantity: number, lots: LotLine[] | null) =>
    act(
      async () => {
        try {
          return await apiRequest("/workshop/withdrawals", {
            method: "POST",
            body: JSON.stringify({ part_id: part.id, work_order_id: job.id, quantity, lots }),
          });
        } catch (err) {
          // No batch within its best-before date where it is taken from.
          const batchNeeded =
            err instanceof ApiError &&
            typeof err.detail === "string" &&
            err.detail.startsWith("Give the batch number:");
          if (batchNeeded && lots === null) {
            setLotQuestion({
              part,
              quantity,
              kind: "batch",
              locationId: locationForTaking(locations, part, currentUser.id)?.id ?? null,
            });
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
      setLotQuestion({
        part,
        quantity,
        kind: "serial",
        locationId: locationForTaking(locations, part, currentUser.id)?.id ?? null,
      });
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
          <span className={`status-pill ${job.status}`}>{STATUS_LABELS[job.status]}</span>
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
            <details>
              <summary>Maskinhistorik ({detail.machine_history.length})</summary>
              {detail.machine_history.length === 0 ? (
                <p className="job-note">Inga tidigare jobb.</p>
              ) : (
                <ul className="history">
                  {detail.machine_history.map((entry) => (
                    <li key={entry.work_order_id}>
                      <strong>{entry.completed_at ? entry.completed_at.slice(0, 10) : "–"}</strong>{" "}
                      {entry.text ?? "–"} <span className="job-muted">AO {entry.order_number}</span>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </div>
        )}

        {job.description && (
          <p className="job-task">
            <strong>Uppdrag:</strong> {job.description}
          </p>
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
                  {person.email}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      {(error || notice) && (
        <p className={error ? "job-error" : "job-success"} role="status">
          {error || notice}
        </p>
      )}

      <section className="job-card clock-card">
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
            <button
              type="button"
              className="button secondary big-round"
              disabled={busy}
              onClick={() => act(() => apiRequest(`/workshop/work-orders/${job.id}/pause`, { method: "POST" }), "Kunde inte pausa.")}
            >
              <Pause size={22} /> Pausa
            </button>
          ) : (
            <button
              type="button"
              className="button primary big-round"
              disabled={busy}
              onClick={() => act(() => apiRequest(`/workshop/work-orders/${job.id}/start`, { method: "POST" }), "Kunde inte starta.")}
            >
              <Play size={22} /> {job.worked_seconds > 0 ? "Fortsätt" : "Starta"}
            </button>
          ))}
      </section>

      <section className="job-card">
        <h2>Artiklar</h2>
        {mayWork && (
          <>
            <p className="job-note">
              {van ? `Material tas från ${van.name}.` : "Material tas från artikelns hylla i lagret."}
            </p>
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
          readOnly={!mayWork}
          onChange={(event) => saveTextSoon(event.target.value)}
          placeholder="T.ex. bytt bromsskivor och belägg fram, fyllt på bromsvätska, provkört."
        />
        {mayWork && <p className="job-note">Texten sparas automatiskt och följer med till fakturan.</p>}
      </section>

      {mayWork && (
        <button
          type="button"
          className="button primary huge"
          disabled={busy}
          onClick={() => {
            window.clearTimeout(saveTimer.current);
            void act(
              () =>
                apiRequest(`/workshop/work-orders/${job.id}/complete`, {
                  method: "POST",
                  body: JSON.stringify({ work_text: text }),
                }),
              "Kunde inte avsluta arbetsordern.",
              "Klart! Ordern ligger nu hos kontoret för fakturering.",
            );
          }}
        >
          Klar – skicka till fakturering
        </button>
      )}

      {closed && (
        <section className="job-card">
          <h2>{job.status === "invoiced" ? "Fakturerad" : "Underlag för faktura"}</h2>
          <dl className="sums">
            <dt>
              Arbete {formatHours(detail.hours)} à {formatMoney(detail.hourly_rate)}
            </dt>
            <dd>{formatMoney(detail.labor_amount)}</dd>
            <dt>Artiklar</dt>
            <dd>{formatMoney(detail.parts_amount)}</dd>
            <dt className="sum-total">Summa exkl. moms</dt>
            <dd className="sum-total">{formatMoney(detail.total_amount)}</dd>
          </dl>
          <p className="job-note">
            Klockan visade {formatClock(job.worked_seconds)}
            {job.completed_at ? `, klar ${job.completed_at.slice(0, 10)}` : ""}
            {job.invoiced_at ? `, fakturerad ${job.invoiced_at.slice(0, 10)}` : ""}.
          </p>

          {isOffice && job.status === "completed" && (
            <>
              <label className="job-field">
                <span>Debiterade timmar (ändra vid behov)</span>
                <span className="job-row">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.25"
                    value={hoursInput}
                    onChange={(event) => setHoursInput(event.target.value)}
                  />
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy || hoursInput === (job.billed_hours ?? "") || hoursInput === ""}
                    onClick={() =>
                      act(
                        () =>
                          apiRequest(`/workshop/work-orders/${job.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ billed_hours: hoursInput }),
                          }),
                        "Kunde inte ändra timmarna.",
                        "Timmarna är ändrade.",
                      )
                    }
                  >
                    Spara
                  </button>
                </span>
              </label>
              <div className="job-actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    const basis = invoiceText({
                      orderNumber: job.order_number,
                      customer: customer?.name ?? "–",
                      machine: machine ? `${machine.machine_number} ${machine.model}` : "–",
                      workText: job.work_text,
                      hours: detail.hours,
                      rate: detail.hourly_rate,
                      labor: detail.labor_amount,
                      lines: detail.lines,
                      total: detail.total_amount,
                    });
                    navigator.clipboard
                      ?.writeText(basis)
                      .then(() => setNotice("Underlaget är kopierat. Klistra in det i faktureringen."))
                      .catch(() => setError("Kunde inte kopiera. Markera texten och kopiera själv."));
                  }}
                >
                  <Copy size={18} /> Kopiera underlag
                </button>
                {canInvoice && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() =>
                      act(
                        () => apiRequest(`/workshop/work-orders/${job.id}/invoiced`, { method: "POST" }),
                        "Kunde inte markera som fakturerad.",
                        "Markerad som fakturerad.",
                      )
                    }
                  >
                    <Check size={18} /> Markera fakturerad
                  </button>
                )}
                <button
                  type="button"
                  className="button ghost"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => apiRequest(`/workshop/work-orders/${job.id}/reopen`, { method: "POST" }),
                      "Kunde inte öppna arbetsordern igen.",
                      "Arbetsordern är öppen igen.",
                    )
                  }
                >
                  <RotateCcw size={18} /> Öppna igen
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

export default JobView;
