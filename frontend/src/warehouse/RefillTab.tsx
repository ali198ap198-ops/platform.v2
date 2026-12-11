import { useState, type FormEvent } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import { newIdempotencyKey } from "../api/idempotency";
import type {
  LocationLevel,
  Part,
  PickListJob,
  StockLocation,
  StockTransferCreate,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatQuantity, parseQuantity } from "../shared/quantities";
import { isActive, locationLabel, vehicleOf } from "../shared/locations";
import { todayIso, trackingOf } from "../shared/lots";
import { userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import PartPicker from "./PartPicker";

type Props = {
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  currentUser: WorkshopUser;
  // May set van levels (manage parts).
  canManage: boolean;
  // May move stock.
  canMove: boolean;
  onTransfer: (payload: StockTransferCreate, idempotencyKey: string) => Promise<unknown>;
};

/** The day after `day` (ISO), the usual day to pick for. */
function nextDay(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * Fyll på bilar: the pick list (parts planned on tomorrow's jobs, into the
 * technician's van) and refilling a van up to its levels. Both are
 * ordinary transfers. Parts with batch or serial numbers are moved under
 * "Flytta varor", where the lots are chosen.
 */
function RefillTab({ parts, partsById, locations, currentUser, canManage, canMove, onTransfer }: Props) {
  const vans = locations.filter((location) => location.kind === "vehicle" && isActive(location));
  const [vanId, setVanId] = useState(() => vehicleOf(locations, currentUser.id)?.id ?? vans[0]?.id ?? "");
  const [day, setDay] = useState(() => nextDay(todayIso()));
  const placeName = (id: string | null) => {
    const location = locations.find((item) => item.id === id);
    return location ? locationLabel(location) : "–";
  };

  return (
    <div className="refill">
      <PickList
        day={day}
        onDay={setDay}
        partsById={partsById}
        currentUser={currentUser}
        canMove={canMove}
        placeName={placeName}
        onTransfer={onTransfer}
      />
      <section className="panel-card">
        <div className="workshop-list-heading">
          <h2>Fyll på en servicebil</h2>
          {vans.length > 0 && (
            <select className="panel-select" value={vanId} onChange={(event) => setVanId(event.target.value)} aria-label="Servicebil">
              {vans.map((van) => (
                <option key={van.id} value={van.id}>
                  {locationLabel(van)}
                </option>
              ))}
            </select>
          )}
        </div>
        {vans.length === 0 ? (
          <p className="part-picker-hint">Det finns inga servicebilar. Lägg till dem under Platser.</p>
        ) : (
          vanId && (
            <VanLevels
              key={vanId}
              vanId={vanId}
              parts={parts}
              partsById={partsById}
              canManage={canManage}
              canMove={canMove}
              placeName={placeName}
              onTransfer={onTransfer}
            />
          )
        )}
      </section>
    </div>
  );
}

type Move = { partId: string; from: string; to: string; quantity: number };

/** Moves one after another; each keeps its key until it succeeds, so a
 * retry never moves twice. Returns how many went through. */
async function moveAll(
  moves: Move[],
  keys: Map<string, string>,
  onTransfer: Props["onTransfer"],
): Promise<number> {
  let done = 0;
  for (const move of moves) {
    const id = `${move.partId}:${move.from}:${move.to}`;
    const key = keys.get(id) ?? newIdempotencyKey();
    keys.set(id, key);
    await onTransfer(
      { part_id: move.partId, from_location_id: move.from, to_location_id: move.to, quantity: move.quantity },
      key,
    );
    keys.delete(id);
    done += 1;
  }
  return done;
}

function PickList({
  day,
  onDay,
  partsById,
  currentUser,
  canMove,
  placeName,
  onTransfer,
}: {
  day: string;
  onDay: (day: string) => void;
  partsById: Map<string, Part>;
  currentUser: WorkshopUser;
  canMove: boolean;
  placeName: (id: string | null) => string;
  onTransfer: Props["onTransfer"];
}) {
  const userDirectory = useUserDirectory();
  const query = useApiQuery<PickListJob[]>(day ? `/workshop/pick-list?date=${day}` : null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [keys] = useState(() => new Map<string, string>());

  async function pick(job: PickListJob) {
    if (!job.van_location_id) return;
    const moves = job.lines
      .filter((line) => line.to_pick > 0 && line.source_stock > 0 && trackingOf(partsById.get(line.part_id)) === "none")
      .map((line) => ({
        partId: line.part_id,
        from: line.source_location_id,
        to: job.van_location_id as string,
        // Never more than the shelf has: the rest is ordered, not moved.
        quantity: Math.min(line.to_pick, line.source_stock),
      }));
    setBusy(job.work_order_id);
    setMessage(null);
    try {
      const done = await moveAll(moves, keys, onTransfer);
      setMessage({ text: `Order ${job.order_number}: ${done} artiklar lagda i ${placeName(job.van_location_id)}.`, ok: true });
    } catch (err) {
      setMessage({ text: workshopErrorMessage(err, "Kunde inte flytta allt. Försök igen."), ok: false });
    } finally {
      setBusy("");
    }
  }

  const jobs = query.data ?? [];
  return (
    <section className="panel-card">
      <div className="workshop-list-heading">
        <h2>Plocklista</h2>
        <label className="pick-day">
          Jobb planerade
          <input type="date" className="panel-select" value={day} onChange={(event) => onDay(event.target.value)} />
        </label>
      </div>
      <p className="part-picker-hint">
        Material som kontoret har planerat på jobben och som saknas i teknikerns bil. "Lägg i bilen" flyttar det från
        lagret till teknikerns servicebil.
      </p>
      {query.error ? (
        <div className="notice error">{workshopErrorMessage(query.error, "Kunde inte hämta plocklistan.")}</div>
      ) : !query.data ? (
        <p className="part-picker-hint">Hämtar plocklistan...</p>
      ) : jobs.length === 0 ? (
        <p>Inget planerat material för den dagen.</p>
      ) : (
        jobs.map((job) => {
          const left = job.lines.filter((line) => line.to_pick > 0);
          const tracked = left.filter((line) => trackingOf(partsById.get(line.part_id)) !== "none");
          return (
            <div key={job.work_order_id} className="pick-job">
              <h3>
                Order {job.order_number}
                {job.customer_name ? ` · ${job.customer_name}` : ""}
                <span className="part-picker-hint">
                  {" "}
                  · {job.assigned_to ? userLabel(job.assigned_to, currentUser, userDirectory) : "ingen tekniker"}
                  {job.van_location_id ? ` · ${placeName(job.van_location_id)}` : " · ingen servicebil"}
                </span>
              </h3>
              {job.description && <p className="part-picker-hint">{job.description}</p>}
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Artikel</th>
                      <th>Planerat</th>
                      <th>Att plocka</th>
                      <th>Från</th>
                      <th>I bilen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.lines.map((line) => (
                      <tr key={line.part_id} className={line.to_pick === 0 ? "pick-done" : ""}>
                        <td>
                          {line.article_number} {line.name}
                        </td>
                        <td>{formatQuantity(line.planned, line.unit)}</td>
                        <td>{line.to_pick === 0 ? "Klart" : formatQuantity(line.to_pick, line.unit)}{line.to_pick > line.source_stock && line.to_pick > 0 && <span className="workshop-warning-text"> Räcker inte i lagret.</span>}</td>
                        <td>
                          {placeName(line.source_location_id)} ({formatQuantity(line.source_stock, line.unit)})
                        </td>
                        <td>{line.van_stock === null ? "–" : formatQuantity(line.van_stock, line.unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {tracked.length > 0 && (
                <p className="part-picker-hint">
                  {tracked.map((line) => line.article_number).join(", ")} har batch- eller serienummer: flytta under "Flytta
                  varor".
                </p>
              )}
              {canMove && job.van_location_id && left.length > tracked.length && (
                <button type="button" className="button" disabled={busy !== ""} onClick={() => void pick(job)}>
                  {busy === job.work_order_id ? "Flyttar..." : "Lägg i bilen"}
                </button>
              )}
            </div>
          );
        })
      )}
      {message && <div className={`notice ${message.ok ? "success" : "error"}`}>{message.text}</div>}
    </section>
  );
}

function VanLevels({
  vanId,
  parts,
  partsById,
  canManage,
  canMove,
  placeName,
  onTransfer,
}: {
  vanId: string;
  parts: Part[];
  partsById: Map<string, Part>;
  canManage: boolean;
  canMove: boolean;
  placeName: (id: string | null) => string;
  onTransfer: Props["onTransfer"];
}) {
  const client = useApiClient();
  const path = `/workshop/locations/${vanId}/levels`;
  const query = useApiQuery<LocationLevel[]>(path);
  const [adding, setAdding] = useState<Part | null>(null);
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [keys] = useState(() => new Map<string, string>());

  const rows = query.data ?? [];
  const movable = (row: LocationLevel) =>
    row.refill > 0 && row.source_location_id !== null && row.source_stock > 0 && trackingOf(partsById.get(row.part_id)) === "none";
  const refills = rows.filter(movable);

  async function saveLevel(partId: string, min: number | null, max: number | null) {
    setBusy(true);
    setMessage(null);
    try {
      await client.request(`${path}/${partId}`, {
        method: "PUT",
        body: JSON.stringify({ min_level: min, max_level: max }),
      });
      return true;
    } catch (err) {
      setMessage({ text: workshopErrorMessage(err, "Kunde inte spara nivån."), ok: false });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!adding) return;
    const min = parseQuantity(minText, adding, true);
    const max = parseQuantity(maxText, adding, false);
    if (min === null || max === null) {
      setMessage({ text: "Ange minsta och högsta antal, t.ex. 2 och 6.", ok: false });
      return;
    }
    if (await saveLevel(adding.id, min, max)) {
      setAdding(null);
      setMinText("");
      setMaxText("");
    }
  }

  async function refillAll(selection: LocationLevel[]) {
    setBusy(true);
    setMessage(null);
    try {
      const done = await moveAll(
        // Never more than the shelf has.
        selection.map((row) => ({
          partId: row.part_id,
          from: row.source_location_id as string,
          to: vanId,
          quantity: Math.min(row.refill, row.source_stock),
        })),
        keys,
        onTransfer,
      );
      setMessage({ text: `Fyllde på ${done} ${done === 1 ? "artikel" : "artiklar"}.`, ok: true });
    } catch (err) {
      setMessage({ text: workshopErrorMessage(err, "Kunde inte fylla på allt. Försök igen."), ok: false });
    } finally {
      setBusy(false);
    }
  }

  if (query.error) return <div className="notice error">{workshopErrorMessage(query.error, "Kunde inte hämta nivåerna.")}</div>;
  if (!query.data) return <p className="part-picker-hint">Hämtar...</p>;

  return (
    <>
      <p className="part-picker-hint">
        Bestäm vad bilen ska ha med sig. När en artikel går under minsta antal fylls den på upp till högsta antal från sin
        plats i lagret.
      </p>
      {rows.length === 0 ? (
        <p>Inga nivåer för den här bilen än.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Artikel</th>
                <th>I bilen</th>
                <th>Min / max</th>
                <th>Fyll på</th>
                {canManage && <th aria-label="Ta bort" />}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.part_id}>
                  <td>
                    {row.article_number} {row.name}
                  </td>
                  <td className={row.stock < row.min_level ? "workshop-warning-text" : ""}>{formatQuantity(row.stock, row.unit)}</td>
                  <td>
                    {formatQuantity(row.min_level, row.unit)} / {formatQuantity(row.max_level, row.unit)}
                  </td>
                  <td>
                    {row.refill > 0
                      ? `${formatQuantity(row.refill, row.unit)} från ${placeName(row.source_location_id)} (${formatQuantity(row.source_stock, row.unit)})`
                      : "–"}
                    {row.refill > row.source_stock && row.refill > 0 && (
                      <span className="workshop-warning-text"> Räcker inte i lagret.</span>
                    )}
                    {canMove && movable(row) && (
                      <>
                        {" "}
                        <button type="button" className="link-button" disabled={busy} onClick={() => void refillAll([row])}>
                          Fyll på
                        </button>
                      </>
                    )}
                  </td>
                  {canManage && (
                    <td>
                      <button type="button" className="link-button" disabled={busy} onClick={() => void saveLevel(row.part_id, null, null)}>
                        Ta bort
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canMove && refills.length > 1 && (
        <button type="button" className="button" disabled={busy} onClick={() => void refillAll(refills)}>
          Fyll på allt ({refills.length} artiklar)
        </button>
      )}
      {canManage && (
        <form className="purchase-actions" onSubmit={add}>
          <div className="workshop-field">
            <span>Lägg till artikel</span>
            <PartPicker parts={parts.filter((part) => !rows.some((row) => row.part_id === part.id))} selectedPart={adding} onSelect={setAdding} />
          </div>
          <label>
            Minst
            <input className="panel-select quantity-input" inputMode="decimal" value={minText} onChange={(event) => setMinText(event.target.value)} />
          </label>
          <label>
            Högst
            <input className="panel-select quantity-input" inputMode="decimal" value={maxText} onChange={(event) => setMaxText(event.target.value)} />
          </label>
          <button type="submit" className="button secondary" disabled={busy || !adding}>
            Spara nivå
          </button>
        </form>
      )}
      {message && <div className={`notice ${message.ok ? "success" : "error"}`}>{message.text}</div>}
    </>
  );
}

export default RefillTab;
