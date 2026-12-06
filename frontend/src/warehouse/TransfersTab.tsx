import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Part, StockLocation, StockTransfer, StockTransferCreate, WorkshopUser } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { balanceAt, isActive, locationForPart, locationLabel, vehicleOf } from "../shared/locations";
import { newIdempotencyKey } from "./receipts";
import { formatQuantity, parseQuantity, quantityProblem, quantityStep, roundQuantity } from "../shared/quantities";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import LocationSelect from "./LocationSelect";
import PartPicker from "./PartPicker";
import LotFields from "./LotFields";
import { usePartLots } from "./partLots";
import {
  EMPTY_LOT_DRAFT,
  formatLots,
  lotDraftFromGs1,
  lotRequest,
  todayIso,
  trackingOf,
  type LotDraft,
} from "../shared/lots";
import type { DocumentLot } from "../shared/types";
import type { Gs1 } from "../shared/gs1";

type Props = {
  locations: StockLocation[];
  parts: Part[];
  partsById: Map<string, Part>;
  transfers: StockTransfer[];
  currentUser: WorkshopUser;
  canMove: boolean;
  // idempotencyKey is the same for retries of one transfer.
  onCreate: (data: StockTransferCreate, idempotencyKey: string) => Promise<StockTransfer>;
};

type Confirmation = { partId: string; quantity: number; fromId: string; toId: string; lots: DocumentLot[] };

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
  const [lotDraft, setLotDraft] = useState<LotDraft>(EMPTY_LOT_DRAFT);
  const quantityRef = useRef<HTMLInputElement>(null);
  // As for receipts: kept while a failed transfer is retried unchanged.
  const idempotencyKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (partId) quantityRef.current?.focus();
  }, [partId]);

  const locationsById = useMemo(() => new Map(locations.map((location) => [location.id, location])), [locations]);
  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const { lots: knownLots } = usePartLots(selectedPart);
  const serial = trackingOf(selectedPart) === "serial";
  const typedQuantity = parseQuantity(quantity, selectedPart);
  const lotReq = selectedPart
    ? lotRequest(selectedPart, "take", lotDraft, typedQuantity, knownLots)
    : { lots: null, quantity: null, problem: null };
  // Serial numbers: one unit each, so the quantity is their count.
  const quantityValue = serial ? lotReq.quantity : typedQuantity;
  const today = todayIso();
  const from = locationsById.get(fromId);
  const to = locationsById.get(toId);
  const ready =
    selectedPart !== null &&
    quantityValue !== null &&
    !lotReq.problem &&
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
    setLotDraft(EMPTY_LOT_DRAFT);
    setPartId(part?.id ?? null);
    if (part && !fromId) {
      const home = locationForPart(locations, part);
      if (home && home.id !== toId) setFromId(home.id);
    }
  }

  // A GS1 code scanned into the picker names the batch or serial number.
  function scannedGs1(part: Part, gs1: Gs1, perScan: number) {
    setLotDraft(lotDraftFromGs1(gs1, trackingOf(part), "take"));
    if (trackingOf(part) !== "serial") setQuantity(String(gs1.count ?? perScan).replace(".", ","));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !selectedPart || quantityValue === null || saving) return;
    setSaving(true);
    setError("");
    setConfirmation(null);
    idempotencyKeyRef.current ??= newIdempotencyKey();
    try {
      const transfer = await onCreate(
        {
          part_id: selectedPart.id,
          from_location_id: fromId,
          to_location_id: toId,
          quantity: quantityValue,
          lots: lotReq.lots,
        },
        idempotencyKeyRef.current,
      );
      idempotencyKeyRef.current = null;
      setConfirmation({ partId: selectedPart.id, quantity: quantityValue, fromId, toId, lots: transfer.lots ?? [] });
      // The locations stay: several parts are usually moved the same way.
      setPartId(null);
      setQuantity("");
      setLotDraft(EMPTY_LOT_DRAFT);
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
              <PartPicker
                parts={parts}
                selectedPart={selectedPart}
                onSelect={selectPart}
                onGs1={scannedGs1}
                disabled={saving}
              />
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
            {!serial && (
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
            )}
            {selectedPart && trackingOf(selectedPart) !== "none" && (
              <LotFields
                part={selectedPart}
                mode="take"
                lots={knownLots}
                locationId={fromId}
                draft={lotDraft}
                onChange={(next) => {
                  changed();
                  setLotDraft(next);
                }}
                quantity={typedQuantity}
                today={today}
                disabled={saving}
              />
            )}
          </div>

          {selectedPart && !serial && quantityProblem(quantity, selectedPart) && (
            <div className="workshop-warning workshop-form-message">{quantityProblem(quantity, selectedPart)}</div>
          )}
          {selectedPart && lotReq.problem && (!serial || lotDraft.serialText.trim() !== "" || lotDraft.serials.length > 0) && (
            <div className="workshop-warning workshop-form-message">{lotReq.problem}</div>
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
              {confirmedPart ? `${confirmedPart.article_number} ${confirmedPart.name}` : "artikel"}
              {confirmation.lots.length > 0 && ` (${formatLots(confirmation.lots, trackingOf(confirmedPart))})`} från{" "}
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
                      <td className="num">
                        {formatQuantity(item.quantity, part?.unit)}
                        {item.lots && item.lots.length > 0 && (
                          <small className="part-row-description">{formatLots(item.lots, trackingOf(part))}</small>
                        )}
                      </td>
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
