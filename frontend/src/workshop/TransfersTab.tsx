import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Part, StockLocation, StockTransfer, StockTransferCreate, WorkshopUser } from "./types";
import { workshopErrorMessage } from "./messages";
import { balanceAt, isActive, locationForPart, locationLabel, vehicleOf } from "./locations";
import { newIdempotencyKey } from "./receipts";
import { formatQuantity, parseQuantity, quantityProblem, quantityStep, roundQuantity } from "./quantities";
import { formatDateTime, userLabel } from "./utils";
import { useUserDirectory } from "./userDirectory";
import LocationSelect from "./LocationSelect";
import PartPicker from "./PartPicker";

type Props = {
  locations: StockLocation[];
  parts: Part[];
  partsById: Map<string, Part>;
  transfers: StockTransfer[];
  currentUser: WorkshopUser;
  canMove: boolean;
  // idempotencyKey is the same for retries of one transfer.
  onCreate: (data: StockTransferCreate, idempotencyKey: string) => Promise<void>;
};

type Confirmation = { partId: string; quantity: number; fromId: string; toId: string };

// "Flytt": move stock between locations, e.g. load a van from the
// warehouse or put material back on the shelf.
function TransfersTab({ locations, parts, partsById, transfers, currentUser, canMove, onCreate }: Props) {
  const userDirectory = useUserDirectory();
  const myVan = vehicleOf(locations, currentUser.id);
  const [partId, setPartId] = useState<string | null>(null);
  const [fromId, setFromId] = useState("");
  // Loading one's own van is the usual case.
  const [toId, setToId] = useState(myVan?.id ?? "");
  const [quantity, setQuantity] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  // As for receipts: kept while a failed transfer is retried unchanged.
  const idempotencyKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (partId) quantityRef.current?.focus();
  }, [partId]);

  const locationsById = useMemo(() => new Map(locations.map((location) => [location.id, location])), [locations]);
  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const quantityValue = parseQuantity(quantity, selectedPart);
  const from = locationsById.get(fromId);
  const to = locationsById.get(toId);
  const ready =
    selectedPart !== null &&
    quantityValue !== null &&
    from !== undefined &&
    to !== undefined &&
    from.id !== to.id &&
    isActive(from) &&
    isActive(to);

  function changed() {
    idempotencyKeyRef.current = null;
    setError("");
  }

  function selectPart(part: Part | null) {
    changed();
    setPartId(part?.id ?? null);
    if (part && !fromId) {
      const home = locationForPart(locations, part);
      if (home && home.id !== toId) setFromId(home.id);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !selectedPart || quantityValue === null || saving) return;
    setSaving(true);
    setError("");
    setConfirmation(null);
    idempotencyKeyRef.current ??= newIdempotencyKey();
    try {
      await onCreate(
        { part_id: selectedPart.id, from_location_id: fromId, to_location_id: toId, quantity: quantityValue },
        idempotencyKeyRef.current,
      );
      idempotencyKeyRef.current = null;
      setConfirmation({ partId: selectedPart.id, quantity: quantityValue, fromId, toId });
      // The locations stay: several parts are usually moved the same way.
      setPartId(null);
      setQuantity("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera flytten."));
    } finally {
      setSaving(false);
    }
  }

  const fromBalance = selectedPart && from ? balanceAt(selectedPart, from.id) : 0;
  const toBalance = selectedPart && to ? balanceAt(selectedPart, to.id) : 0;
  const confirmedPart = confirmation ? partsById.get(confirmation.partId) : undefined;
  const name = (id: string) => {
    const location = locationsById.get(id);
    return location ? locationLabel(location) : "okänd plats";
  };

  return (
    <>
      {canMove && (
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Flytta material</h2>
          <p className="part-picker-hint">
            Flytta mellan lagret och en servicebil, mellan hyllor, eller tillbaka till lagret. Saldot ändras på
            båda platserna och flytten sparas med vem som gjorde den.
          </p>
          <div className="user-form-grid">
            <div className="workshop-field">
              <span>Artikel</span>
              <PartPicker parts={parts} selectedPart={selectedPart} onSelect={selectPart} disabled={saving} />
            </div>
            <label>
              Från
              <LocationSelect
                locations={locations}
                value={fromId}
                part={selectedPart}
                excludeId={toId}
                disabled={saving}
                onChange={(id) => {
                  changed();
                  setFromId(id);
                }}
              />
            </label>
            <label>
              Till
              <LocationSelect
                locations={locations}
                value={toId}
                part={selectedPart}
                excludeId={fromId}
                disabled={saving}
                onChange={(id) => {
                  changed();
                  setToId(id);
                }}
              />
            </label>
            <label>
              Antal{selectedPart ? ` (${selectedPart.unit})` : ""}
              <input
                ref={quantityRef}
                className="user-role-select workshop-quantity"
                type="number"
                min={0}
                step={quantityStep(selectedPart)}
                value={quantity}
                onChange={(event) => {
                  changed();
                  setQuantity(event.target.value);
                }}
                disabled={saving || !selectedPart}
                required
              />
            </label>
          </div>

          {selectedPart && quantityProblem(quantity, selectedPart) && (
            <div className="workshop-warning workshop-form-message">{quantityProblem(quantity, selectedPart)}</div>
          )}
          {selectedPart && quantityValue !== null && from && to && (
            <p className="part-picker-hint">
              {locationLabel(from)}: {formatQuantity(fromBalance, selectedPart.unit)} →{" "}
              {formatQuantity(roundQuantity(fromBalance - quantityValue), selectedPart.unit)}.{" "}
              {locationLabel(to)}: {formatQuantity(toBalance, selectedPart.unit)} →{" "}
              {formatQuantity(roundQuantity(toBalance + quantityValue), selectedPart.unit)}.
            </p>
          )}
          {selectedPart && quantityValue !== null && from && quantityValue > fromBalance && (
            <div className="workshop-warning workshop-form-message">
              {locationLabel(from)} visar bara {formatQuantity(fromBalance, selectedPart.unit)}. Flytten registreras
              ändå, och platsen flaggas för inventering.
            </div>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {confirmation && (
            <div className="workshop-success workshop-form-message">
              Flyttat: {formatQuantity(confirmation.quantity, confirmedPart?.unit)}{" "}
              {confirmedPart ? `${confirmedPart.article_number} ${confirmedPart.name}` : "artikel"} från{" "}
              {name(confirmation.fromId)} till {name(confirmation.toId)}.
            </div>
          )}
          <button className="user-primary-button" type="submit" disabled={saving || !ready}>
            {saving ? "Flyttar..." : "Registrera flytt"}
          </button>
        </form>
      )}

      <div className="users-list-section">
        <h2>Senaste flyttar</h2>
        {transfers.length === 0 ? (
          <p>Inga flyttar har registrerats ännu.</p>
        ) : (
          <div className="users-table-wrap">
            <table className="users-table">
              <thead>
                <tr>
                  <th>Tidpunkt</th>
                  <th>Artikel</th>
                  <th>Från</th>
                  <th>Till</th>
                  <th className="num">Antal</th>
                  <th>Av</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((item) => {
                  const part = partsById.get(item.part_id);
                  return (
                    <tr key={item.id}>
                      <td>{formatDateTime(item.created_at)}</td>
                      <td>
                        {part ? (
                          <>
                            <strong>{part.article_number}</strong> {part.name}
                          </>
                        ) : (
                          "Okänd artikel"
                        )}
                      </td>
                      <td>{name(item.from_location_id)}</td>
                      <td>{name(item.to_location_id)}</td>
                      <td className="num">{formatQuantity(item.quantity, part?.unit)}</td>
                      <td>{userLabel(item.user_id, currentUser, userDirectory)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export default TransfersTab;
