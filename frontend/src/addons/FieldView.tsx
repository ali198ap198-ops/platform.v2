import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Mic, ScanBarcode, Star } from "lucide-react";
import { isQueued } from "../api/client";
import { useApiQuery } from "../api/query";
import { useOffline, useOfflineStore, useQueuedFor, useReloadWhenDelivered } from "../offline/OfflineContext";
import { entryLabel } from "../offline/queue";
import { findParts, partForCode } from "../shared/jobLogic";
import type { Job, StockPart } from "../shared/jobTypes";
import { balanceAt, locationForTaking } from "../shared/locations";
import { translateBackendMessage } from "../shared/messages";
import { formatQuantity, parseQuantity, quantityProblem } from "../shared/quantities";
import { scanFeedback } from "../shared/scanFeedback";
import { browserStorage } from "../shared/storage";
import type { AppUser, StockLocation } from "../shared/types";
import { formatDateTime } from "../shared/utils";
import { SHIPMENT_TEXT, amountText, readDraft, saveDraft, typedNumber } from "./addons";
import { useAction, useAddon } from "./requests";
import { Card, ChoosePart, Empty, Field, Page } from "./ui";
import { parseSpoken, placesFor, speechRecognition } from "./voice";

const BarcodeScanner = lazy(() => import("../shared/BarcodeScanner"));

type Person = { id: string; email: string };
type Row = {
  id: string; part_id: string; article_number: string; part_name: string; unit: string; whole_units: boolean; quantity: string; returned: string;
  may_return: string; location_id: string; location_name: string; location_code: string; home_name: string | null; home_code: string | null;
  user_name: string | null; created_at: string; lots: { number: string; quantity: string }[]; returns: { id: string; quantity: string; reason: string; created_at: string }[];
};

const withdrawals = (orderId: string) => `/work-orders/${orderId}/withdrawals`;

/** Register material in one flow. The order and the place it is taken from
 * are always in sight; what is begun is kept on the device. */
export function RegisterMaterial({ job, user }: { job: Job; user: AppUser }) {
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  const locations = (useApiQuery<StockLocation[]>("/workshop/locations").data ?? []).filter((each) => !each.archived_at);
  const people = useApiQuery<Person[]>("/workshop/technicians").data ?? [];
  const mine = useAddon<{ favorites: string[]; recent: string[] }>("/favorites");
  const saved = useAddon<Row[]>(withdrawals(job.id));
  const queued = useQueuedFor(job.id);
  useReloadWhenDelivered(job.id, saved.reload);
  const store = useOfflineStore();
  const { online } = useOffline();
  const action = useAction();
  const [draft] = useState(() => readDraft(browserStorage(), user.id));
  const [foreign, setForeign] = useState(draft && draft.orderId !== job.id ? draft : null);
  const begun = draft?.orderId === job.id ? draft : null;
  const [partId, setPartId] = useState(begun?.partId ?? "");
  const [quantity, setQuantity] = useState(begun?.quantity ?? "");
  const [placeId, setPlaceId] = useState(begun?.locationId ?? "");
  const [spoken, setSpoken] = useState("");
  const [heard, setHeard] = useState("");
  const [note, setNote] = useState("");
  const [serials, setSerials] = useState("");
  const [listening, setListening] = useState(false);
  const [scanning, setScanning] = useState(false);
  const recognition = useRef<ReturnType<typeof speechRecognition>>(null);
  useEffect(() => () => recognition.current?.abort(), []);

  const part = parts.find((each) => each.id === partId) ?? null;
  const usual = part ? locationForTaking(locations, part, user.id) : undefined;
  const place = locations.find((each) => each.id === placeId) ?? usual;
  const closed = !["open", "in_progress", "paused"].includes(job.status);

  // Kept as it is typed, so a call or a closed app loses nothing.
  useEffect(() => {
    if (foreign) return;
    saveDraft(browserStorage(), user.id, partId || quantity ? { orderId: job.id, orderNumber: job.order_number, partId, quantity, locationId: placeId } : null);
  }, [foreign, user.id, job.id, job.order_number, partId, quantity, placeId]);

  function understand(text: string) {
    const said = parseSpoken(text);
    const hits = said.part ? findParts(parts, said.part) : [];
    const places = placesFor(said.place, locations, people);
    const [only] = hits;
    setHeard(said.part && hits.length !== 1 ? said.part : "");
    setPartId(hits.length === 1 && only ? only.id : "");
    setQuantity(said.quantity?.replace(".", ",") ?? "");
    setPlaceId(places.length === 1 && places[0] ? places[0].id : "");
    const unclear = [
      !said.quantity && "mängden",
      hits.length !== 1 && (hits.length ? "vilken artikel (flera passar)" : "artikeln"),
      said.place && places.length !== 1 && "lagerplatsen",
      only && hits.length === 1 && said.unit && said.unit !== only.unit && `enheten (artikeln räknas i ${only.unit})`,
    ].filter(Boolean);
    setNote(unclear.length ? `Kontrollera ${unclear.join(", ")}.` : "Kontrollera att allt stämmer och tryck Spara.");
  }

  function listen() {
    const next = speechRecognition();
    if (!next) return;
    recognition.current = next;
    next.lang = "sv-SE";
    next.interimResults = false;
    next.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript ?? "";
      setSpoken(text);
      understand(text);
    };
    next.onerror = (event) => setNote(event.error === "network" ? "Röstinmatning kräver anslutning. Skriv i stället." : "Det gick inte att höra. Försök igen eller skriv.");
    next.onend = () => setListening(false);
    setListening(true);
    setNote("");
    next.start();
  }

  function choose(next: StockPart) {
    setPartId(next.id);
    setHeard("");
    if (!quantity && next.whole_units) setQuantity("1");
  }

  const amount = part ? parseQuantity(quantity, part) : null;
  const numbers = serials.split(/[\s,;]+/).filter(Boolean);
  const serial = part?.tracking === "serial";
  const ready = part && place && amount !== null && !foreign && !closed && (!serial || numbers.length === amount);

  async function save() {
    if (!part || !place || amount === null) return;
    const done = await action.run(async (send) => {
      const answer = await send("/workshop/withdrawals", {
        method: "POST",
        queue: true,
        body: JSON.stringify({
          part_id: part.id, work_order_id: job.id, quantity: amount, location_id: place.id,
          lots: serial ? numbers.map((number) => ({ number, quantity: 1 })) : null,
        }),
      });
      setNote(
        isQueued(answer)
          ? `Sparat på enheten, väntar på anslutning: ${formatQuantity(amount, part.unit)} ${part.name} till order ${job.order_number}.`
          : `Kvitto: ${formatQuantity(amount, part.unit)} ${part.name} från ${place.name} till order ${job.order_number}.`,
      );
    }, "");
    if (!done) return;
    setPartId("");
    setQuantity("");
    setSerials("");
    setSpoken("");
    saveDraft(browserStorage(), user.id, null);
  }

  const chips = (title: string, ids: string[]) => {
    const found = ids.flatMap((id) => parts.find((each) => each.id === id) ?? []);
    return found.length === 0 ? null : (
      <div>
        <p className="addon-muted">{title}</p>
        <div className="addon-tabs">{found.map((each) => <button key={each.id} type="button" onClick={() => choose(each)}>{each.name}</button>)}</div>
      </div>
    );
  };
  const favorite = part && mine.data?.favorites.includes(part.id);

  return (
    <>
      <div className="addon-active" role="status">
        <strong>Order {job.order_number}</strong> {job.description}
        <div>Tas från: <strong>{place ? `${place.name} (${place.code})` : "välj lagerplats"}</strong>{!online && <> <span className="addon-tag warn">Ingen anslutning</span></>}</div>
      </div>
      {closed && <p className="job-note warn">Ordern är avslutad och kan inte få nytt material. Be kontoret öppna den, eller välj en annan order.</p>}
      {foreign && (
        <div className="job-note warn" role="alert">
          <p>Du har en påbörjad rad på order {foreign.orderNumber}: {amountText(foreign.quantity)} {parts.find((each) => each.id === foreign.partId)?.name}. Den hör inte till den här ordern.</p>
          <div className="addon-actions">
            <button type="button" className="button secondary small" onClick={() => { setPartId(foreign.partId); setQuantity(foreign.quantity); setPlaceId(foreign.locationId); setForeign(null); }}>Flytta hit</button>
            <button type="button" className="button ghost small" onClick={() => setForeign(null)}>Släng raden</button>
          </div>
        </div>
      )}
      {action.result}

      <Card title="Lägg till material">
        <div className="addon-form">
          <Field label="Säg eller skriv, till exempel: tolv komma fem liter olja från Saras bil">
            <input value={spoken} onChange={(event) => setSpoken(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); understand(spoken); } }} />
          </Field>
          <div className="addon-actions">
            <button type="button" className="button secondary" disabled={!spoken.trim()} onClick={() => understand(spoken)}>Tolka texten</button>
            {speechRecognition() && (
              <button type="button" className="button secondary" disabled={listening || !online} onClick={listen}>
                <Mic size={18} aria-hidden="true" /> {listening ? "Lyssnar..." : "Prata"}
              </button>
            )}
            <button type="button" className="button secondary" onClick={() => setScanning(true)}><ScanBarcode size={18} aria-hidden="true" /> Skanna</button>
          </div>
          <p className="addon-muted">{speechRecognition() ? "Röst tolkas av webbläsaren och kräver anslutning. Ljudet sparas inte i Havra." : "Den här webbläsaren kan inte tolka tal. Skriv i stället."}</p>
          {note && <p className="job-note" role="status">{note}</p>}
          {heard && !part && (
            <div className="addon-actions">{findParts(parts, heard).map((each) => <button key={each.id} type="button" className="button secondary small" onClick={() => choose(each)}>{each.name} ({each.article_number})</button>)}</div>
          )}
          <ChoosePart parts={parts} label="Artikel" chosen={part} onPick={(next) => (next ? choose(next) : setPartId(""))} />
          {!part && chips("Favoriter", mine.data?.favorites ?? [])}
          {!part && chips("Senast använda", mine.data?.recent ?? [])}
          {part && (
            <button type="button" className="button ghost small" disabled={action.busy} onClick={() => void action.send(favorite ? "DELETE" : "PUT", `/favorites/${part.id}`, undefined, "")}>
              <Star size={16} aria-hidden="true" fill={favorite ? "currentColor" : "none"} /> {favorite ? "Ta bort favorit" : "Spara som favorit"}
            </button>
          )}
          <div className="addon-fields">
            <Field label={`Mängd${part ? ` (${part.unit})` : ""}`}><input inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></Field>
            <Field label="Tas från">
              <select value={place?.id ?? ""} onChange={(event) => setPlaceId(event.target.value)}>
                <option value="">Välj</option>
                {locations.map((each) => <option key={each.id} value={each.id}>{each.name}{part ? ` · ${formatQuantity(balanceAt(part, each.id), part.unit)}` : ""}</option>)}
              </select>
            </Field>
            {serial && <Field label="Serienummer, ett per styck"><input value={serials} onChange={(event) => setSerials(event.target.value)} /></Field>}
          </div>
          {part && quantityProblem(quantity, part) && <p className="job-note warn">{quantityProblem(quantity, part)}</p>}
          {part && place && amount !== null && balanceAt(part, place.id) < amount && <p className="job-note warn">Saldot på platsen är lägre än så. Kontrollera platsen.</p>}
          <button type="button" className="button primary" disabled={action.busy || !ready} onClick={() => void save()}>Spara på order {job.order_number}</button>
        </div>
      </Card>

      <Card title="Rader på ordern">
        <ul className="addon-rows">
          {queued.map((entry) => (
            <li key={entry.id}>
              <div className="addon-head">
                <div>{entryLabel(entry)}<div className="addon-muted">{formatDateTime(new Date(entry.createdAt).toISOString())}</div></div>
                <span className={`addon-tag ${entry.state === "failed" ? "bad" : "warn"}`}>{entry.state === "failed" ? "Konflikt" : "Väntar"}</span>
              </div>
              {entry.state === "failed" && (
                <>
                  <p className="job-error-text">{translateBackendMessage(entry.error ?? "Servern tog inte emot ändringen.")}</p>
                  <div className="addon-actions">
                    <button type="button" className="button secondary small" onClick={() => void store?.retry(entry.id)}>Försök igen</button>
                    <button type="button" className="button danger small" onClick={() => void store?.discard(entry.id)}>Ta bort</button>
                  </div>
                </>
              )}
            </li>
          ))}
          {(saved.data ?? []).map((row) => (
            <li key={row.id} className="addon-head">
              <div>{amountText(row.quantity, row.unit)} {row.part_name}<div className="addon-muted">{row.location_name}, {row.user_name}, {formatDateTime(row.created_at)}</div></div>
              <span className="addon-tag">Synkad</span>
            </li>
          ))}
        </ul>
        {queued.length === 0 && !saved.data?.length && <Empty>Inget material registrerat.</Empty>}
      </Card>

      {scanning && (
        <Suspense fallback={null}>
          <BarcodeScanner
            onClose={() => setScanning(false)}
            onCode={(code: string) => {
              setScanning(false);
              const match = partForCode(parts, code);
              scanFeedback(Boolean(match));
              if (match) {
                choose(match.part);
                if (match.quantity !== 1) setQuantity(String(match.quantity).replace(".", ","));
              } else setNote(`Koden ${code} finns inte bland artiklarna.`);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function ReturnForm({ row, onSaved }: { row: Row; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState(row.may_return.replace(".", ","));
  const [reason, setReason] = useState("");
  const [lot, setLot] = useState("");
  const action = useAction();
  const amount = parseQuantity(quantity, row);
  if (!open) return <>{action.result}<button type="button" className="button secondary small" onClick={() => setOpen(true)}>Lämna tillbaka</button></>;
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action.send("POST", "/returns", { withdrawal_id: row.id, quantity: amount, reason, lot_number: lot || null }, "Returen är sparad.").then((saved) => {
          if (!saved) return;
          setOpen(false);
          onSaved();
        });
      }}
    >
      {action.result}
      <div className="addon-fields">
        <Field label={`Mängd (${row.unit}), högst ${amountText(row.may_return)}`}><input inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></Field>
        <Field label="Orsak"><input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={2000} /></Field>
        {row.lots.length > 1 && (
          <Field label="Batch eller serienummer">
            <select value={lot} onChange={(event) => setLot(event.target.value)}>
              <option value="">Välj</option>
              {row.lots.map((each) => <option key={each.number} value={each.number}>{each.number}</option>)}
            </select>
          </Field>
        )}
      </div>
      <p className="addon-muted">Läggs tillbaka i {row.location_name}. Kräver anslutning.</p>
      <div className="addon-actions">
        <button type="submit" className="button primary small" disabled={action.busy || amount === null || amount > Number(row.may_return) || !reason.trim()}>Spara retur</button>
        <button type="button" className="button ghost small" onClick={() => setOpen(false)}>Avbryt</button>
      </div>
    </form>
  );
}

export function OrderWithdrawals({ job, worker }: { job: Job; worker: boolean }) {
  const { data, waiting, reload } = useAddon<Row[]>(withdrawals(job.id));
  const open = ["open", "in_progress", "paused"].includes(job.status);
  if (!data) return waiting;
  return (
    <Card title="Uttag på ordern" lead="Platsen är där delen verkligen togs. Hemplatsen är där den brukar ligga.">
      {data.length === 0 ? <Empty>Inga uttag.</Empty> : (
        <ul className="addon-rows">
          {data.map((row) => (
            <li key={row.id}>
              <strong>{amountText(row.quantity, row.unit)} {row.part_name}</strong> <span className="addon-muted">{row.article_number}</span>
              <div>Togs från <strong>{row.location_name}</strong> ({row.location_code}){row.home_code && row.home_code !== row.location_code && `. Hemplats: ${row.home_name} (${row.home_code})`}</div>
              <div className="addon-muted">{row.user_name}, {formatDateTime(row.created_at)}</div>
              {row.lots.length > 0 && <div className="addon-muted">Batch eller serienummer: {row.lots.map((lot) => lot.number).join(", ")}</div>}
              {row.returns.map((each) => <div key={each.id}>Retur: {amountText(each.quantity, row.unit)}, {each.reason} <span className="addon-muted">{formatDateTime(each.created_at)}</span></div>)}
              {worker && open && Number(row.may_return) > 0 && <ReturnForm key={row.may_return} row={row} onSaved={reload} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// -------------------------
// Between two places
// -------------------------

type Shipment = {
  id: string; status: string; note: string | null; from_name: string; to_name: string; sent_by: string | null; sent_at: string; closed_at: string | null;
  may_receive: boolean; may_cancel: boolean;
  lines: { id: string; part_name: string; article_number: string; unit: string; quantity: string; received: string }[];
};

function ShipmentCard({ shipment }: { shipment: Shipment }) {
  const action = useAction();
  const [arrived, setArrived] = useState<Record<string, string>>({});
  const left = (line: Shipment["lines"][number]) => String(Math.round((Number(line.quantity) - Number(line.received)) * 1000) / 1000);
  const receive = () => {
    const lines = shipment.lines.flatMap((line) => {
      const quantity = typedNumber(arrived[line.id] ?? left(line));
      return quantity ? [{ id: line.id, quantity }] : [];
    });
    return action.send("POST", `/shipments/${shipment.id}/receive`, { lines }, "Mottagningen är sparad.").then(() => setArrived({}));
  };
  return (
    <Card title={`${shipment.from_name} till ${shipment.to_name}`}>
      <p><span className={`addon-tag${shipment.may_cancel ? " warn" : ""}`}>{SHIPMENT_TEXT[shipment.status]}</span> <span className="addon-muted">{shipment.sent_by}, {formatDateTime(shipment.sent_at)}</span></p>
      {shipment.note && <p>{shipment.note}</p>}
      <ul className="addon-rows">
        {shipment.lines.map((line) => (
          <li key={line.id}>
            {amountText(line.quantity, line.unit)} {line.part_name} <span className="addon-muted">{line.article_number}, mottaget {amountText(line.received, line.unit)}</span>
            {shipment.may_receive && Number(left(line)) > 0 && (
              <Field label={`Kom fram (${line.unit})`}><input inputMode="decimal" value={arrived[line.id] ?? left(line).replace(".", ",")} onChange={(event) => setArrived({ ...arrived, [line.id]: event.target.value })} /></Field>
            )}
          </li>
        ))}
      </ul>
      {action.result}
      <div className="addon-actions">
        {shipment.may_receive && <button type="button" className="button primary" disabled={action.busy} onClick={() => void receive()}>Ta emot</button>}
        {shipment.may_cancel && <button type="button" className="button ghost" disabled={action.busy} onClick={() => void action.send("POST", `/shipments/${shipment.id}/cancel`, undefined, "Det som inte kom fram är tillbaka där det togs.")}>Ta tillbaka resten</button>}
      </div>
    </Card>
  );
}

export function Shipments({ user, mover }: { user: AppUser; mover: boolean }) {
  const { data, waiting } = useAddon<Shipment[]>("/shipments");
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  const locations = (useApiQuery<StockLocation[]>("/workshop/locations").data ?? []).filter((each) => !each.archived_at);
  const action = useAction();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [lines, setLines] = useState<{ partId: string; quantity: string }[]>([]);
  const source = from || locations.find((each) => each.technician_id === user.id)?.id || "";
  const ready = lines.length > 0 && source && to && source !== to && lines.every((line) => parseQuantity(line.quantity, parts.find((each) => each.id === line.partId) ?? null) !== null);
  const choices = <>{locations.map((each) => <option key={each.id} value={each.id}>{each.name} ({each.code})</option>)}</>;
  return (
    <Page title="På väg mellan lagerplatser" lead="Det som är skickat räknas inte som tillgängligt i någon av bilarna förrän det är mottaget.">
      {mover && (
        <Card title="Skicka">
          <div className="addon-form">
            <div className="addon-fields">
              <Field label="Från"><select value={source} onChange={(event) => setFrom(event.target.value)}><option value="">Välj</option>{choices}</select></Field>
              <Field label="Till"><select value={to} onChange={(event) => setTo(event.target.value)}><option value="">Välj</option>{choices}</select></Field>
            </div>
            {lines.map((line) => {
              const part = parts.find((each) => each.id === line.partId);
              return (
                <div key={line.partId} className="addon-head">
                  <Field label={`${part?.name} (${part?.unit}), finns ${part ? formatQuantity(balanceAt(part, source), part.unit) : ""}`}>
                    <input inputMode="decimal" value={line.quantity} onChange={(event) => setLines(lines.map((each) => (each.partId === line.partId ? { ...each, quantity: event.target.value } : each)))} />
                  </Field>
                  <button type="button" className="button ghost small" onClick={() => setLines(lines.filter((each) => each.partId !== line.partId))}>Ta bort</button>
                </div>
              );
            })}
            <ChoosePart parts={parts} label="Lägg till artikel" onPick={(part) => part && !lines.some((line) => line.partId === part.id) && setLines([...lines, { partId: part.id, quantity: "1" }])} />
            {action.result}
            <button
              type="button" className="button primary" disabled={!ready || action.busy}
              onClick={() =>
                void action
                  .send("POST", "/shipments", { from_location_id: source, to_location_id: to, lines: lines.map((line) => ({ part_id: line.partId, quantity: typedNumber(line.quantity) })) }, "Skickat. Mottagaren bekräftar när det kommit fram.")
                  .then((saved) => saved && setLines([]))
              }
            >
              Skicka
            </button>
          </div>
        </Card>
      )}
      {!data ? waiting : data.length === 0 ? <Empty>Inget är skickat.</Empty> : data.map((each) => <ShipmentCard key={each.id} shipment={each} />)}
    </Page>
  );
}
