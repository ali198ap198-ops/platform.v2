import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Part, StockLocation, StockReceipt, StockReceiptCreate, WorkOrder, WorkshopUser } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import { newIdempotencyKey } from "../api/idempotency";
import { MAX_RECEIPT_REFERENCE_LENGTH, normalizeReceiptReference, receiptStockPreview } from "./receipts";
import PartPicker from "./PartPicker";
import LocationSelect from "./LocationSelect";
import { balanceAt, locationForPart, locationLabel } from "../shared/locations";
import { formatQuantity, parseQuantity, quantityProblem, quantityStep } from "../shared/quantities";
import LotFields from "./LotFields";
import DeliveryNotePanel, { type TrackedLine } from "./DeliveryNotePanel";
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
import type { LotLine } from "../shared/types";
import type { Gs1 } from "../shared/gs1";
import type { WorkOrderStatus } from "../shared/jobTypes";
import { isClosed } from "../shared/jobLogic";

type Confirmation = {
  partId: string;
  quantity: number;
  locationId: string;
  orderNumber: string | null;
  lots: LotLine[] | null;
};

type ReceiptsTabProps = {
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  // Open work orders a receipt can go straight onto.
  workOrders: WorkOrder[];
  receipts: StockReceipt[];
  currentUser: WorkshopUser;
  canManage: boolean;
  // idempotencyKey is the same for retries of one receipt.
  onCreate: (data: StockReceiptCreate, idempotencyKey: string) => Promise<void>;
};

function ReceiptsTab({
  parts,
  partsById,
  locations,
  locationsById,
  workOrders,
  receipts,
  currentUser,
  canManage,
  onCreate,
}: ReceiptsTabProps) {
  const userDirectory = useUserDirectory();
  const [partId, setPartId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("");
  const [reference, setReference] = useState("");
  // Where the goods are put; chosen when the part is, from where it is kept.
  const [locationId, setLocationId] = useState("");
  // Goods ordered for a repair go straight onto the work order.
  const [workOrderId, setWorkOrderId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [lotDraft, setLotDraft] = useState<LotDraft>(EMPTY_LOT_DRAFT);
  // Set when a line of a purchase order is received here (it has lots).
  const [orderLine, setOrderLine] = useState<TrackedLine | null>(null);

  const quantityRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Idempotency-Key of the receipt being entered. Kept when a submit fails
  // (e.g. a network error after the server registered it), so submitting
  // again repeats the same receipt instead of registering a second one.
  // Cleared after success and whenever the entered receipt changes.
  const idempotencyKeyRef = useRef<string | null>(null);

  // Same as for withdrawals: move focus synchronously after the part is
  // chosen so a quantity typed right after Enter is not lost.
  useLayoutEffect(() => {
    if (partId) quantityRef.current?.focus();
  }, [partId]);

  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const { lots: knownLots } = usePartLots(selectedPart);
  const serial = trackingOf(selectedPart) === "serial";
  const typedQuantity = parseQuantity(quantity, selectedPart);
  const lotReq = selectedPart
    ? lotRequest(selectedPart, "receive", lotDraft, typedQuantity, knownLots)
    : { lots: null, quantity: null, problem: null };
  // Serial numbers: one unit each, so the quantity is their count.
  const quantityValue = serial ? lotReq.quantity : typedQuantity;
  const lotTouched =
    lotDraft.number.trim() !== "" || lotDraft.serialText.trim() !== "" || lotDraft.bestBefore !== "";
  const today = todayIso();
  const target = locationsById.get(locationId);
  // Started and paused jobs are still open for material; only completed
  // and invoiced ones are closed.
  const openOrders = workOrders.filter((order) => !isClosed(order.status as WorkOrderStatus));
  const order = openOrders.find((item) => item.id === workOrderId);

  function selectPart(part: Part | null) {
    idempotencyKeyRef.current = null;
    setOrderLine(null);
    setPartId(part?.id ?? null);
    setLocationId(part ? locationForPart(locations, part)?.id ?? "" : "");
    setLotDraft(EMPTY_LOT_DRAFT);
    setError("");
  }

  // A GS1 code scanned into the picker names the batch or serial number,
  // the date and how many units the package holds.
  function scannedGs1(part: Part, gs1: Gs1, perScan: number) {
    setLotDraft(lotDraftFromGs1(gs1, trackingOf(part), "receive"));
    if (trackingOf(part) !== "serial") setQuantity(String(gs1.count ?? perScan).replace(".", ","));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPart || quantityValue === null || !locationId || lotReq.problem || saving) return;

    setSaving(true);
    setError("");
    setConfirmation(null);

    idempotencyKeyRef.current ??= newIdempotencyKey();

    try {
      await onCreate(
        {
          part_id: selectedPart.id,
          quantity: quantityValue,
          reference: normalizeReceiptReference(reference),
          location_id: locationId,
          work_order_id: workOrderId || null,
          lots: lotReq.lots,
          purchase_order_line_id: orderLine?.lineId ?? null,
        },
        idempotencyKeyRef.current,
      );
      idempotencyKeyRef.current = null;
      setConfirmation({
        partId: selectedPart.id,
        quantity: quantityValue,
        locationId,
        orderNumber: order?.order_number ?? null,
        lots: lotReq.lots,
      });
      setPartId(null);
      setLocationId("");
      setWorkOrderId("");
      setQuantity("");
      setReference("");
      setLotDraft(EMPTY_LOT_DRAFT);
      setOrderLine(null);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera inleveransen."));
    } finally {
      setSaving(false);
    }
  }

  // Looked up after the refresh, so the stock shown includes the receipt.
  const confirmedPart = confirmation ? partsById.get(confirmation.partId) : undefined;
  const placeName = (id: string) => {
    const location = locationsById.get(id);
    return location ? locationLabel(location) : "okänd plats";
  };

  function receiveTracked(line: TrackedLine) {
    const part = partsById.get(line.partId);
    if (!part) return;
    selectPart(part);
    setOrderLine(line);
    setQuantity(String(line.quantity));
    setReference(line.reference);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <>
      {canManage && (
        <DeliveryNotePanel partsById={partsById} locations={locations} onCreate={onCreate} onTracked={receiveTracked} />
      )}
      {canManage && (
        <form className="panel-card" onSubmit={handleSubmit} ref={formRef}>
          <h2>Registrera inleverans</h2>
          <p className="part-picker-hint">
            Registrera material som har kommit in, till en plats eller direkt till en arbetsorder.
            Lagersaldot ökar direkt och inleveransen sparas med vem som registrerade den.
          </p>
          {orderLine && (
            <div className="notice">
              Tas emot på inköpsorder {orderLine.orderNumber}.{" "}
              <button type="button" className="link-button" onClick={() => setOrderLine(null)}>
                Inte mot ordern
              </button>
            </div>
          )}

          <div className="panel-form-grid">
            {/* Not a <label>: the picker contains buttons. */}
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

            {selectedPart && trackingOf(selectedPart) !== "none" && (
              <LotFields
                part={selectedPart}
                mode="receive"
                lots={knownLots}
                locationId={locationId}
                draft={lotDraft}
                onChange={(next) => {
                  idempotencyKeyRef.current = null;
                  setLotDraft(next);
                }}
                quantity={quantityValue}
                today={today}
                disabled={saving}
              />
            )}

            {!serial && (
            <label>
              Antal{selectedPart ? ` (${selectedPart.unit})` : ""}
              <input
                ref={quantityRef}
                className="panel-select workshop-quantity"
                type="number"
                min={0}
                step={quantityStep(selectedPart)}
                value={quantity}
                onChange={(event) => {
                  idempotencyKeyRef.current = null;
                  setQuantity(event.target.value);
                }}
                disabled={saving || !selectedPart}
                required
              />
            </label>
            )}

            <label>
              Till plats
              <LocationSelect
                locations={locations}
                value={locationId}
                part={selectedPart}
                onChange={(id) => {
                  idempotencyKeyRef.current = null;
                  setLocationId(id);
                }}
                disabled={saving || !selectedPart}
              />
            </label>

            <label>
              Direkt till arbetsorder (valfri)
              <select
                className="panel-select"
                value={workOrderId}
                onChange={(event) => {
                  idempotencyKeyRef.current = null;
                  setWorkOrderId(event.target.value);
                }}
                disabled={saving || !selectedPart}
              >
                <option value="">Nej, till lager</option>
                {openOrders.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.order_number}
                    {item.description ? ` – ${item.description}` : ""}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Referens (valfri)
              <input
                className="panel-select"
                value={reference}
                onChange={(event) => {
                  idempotencyKeyRef.current = null;
                  setReference(event.target.value);
                }}
                maxLength={MAX_RECEIPT_REFERENCE_LENGTH}
                placeholder="T.ex. följesedel eller inköpsordernummer"
                disabled={saving || !selectedPart}
              />
            </label>
          </div>

          {selectedPart && !serial && quantity.trim() !== "" && typedQuantity === null && (
            <div className="workshop-warning workshop-form-message">
              {quantityProblem(quantity, selectedPart)}
            </div>
          )}
          {selectedPart && lotReq.problem && (lotTouched || typedQuantity !== null) && (
            <div className="workshop-warning workshop-form-message">{lotReq.problem}</div>
          )}
          {selectedPart && quantityValue !== null && target && (
            <p className="part-picker-hint">
              {order
                ? `Materialet läggs direkt på arbetsorder ${order.order_number}; saldot på ${locationLabel(target)} ändras inte.`
                : `${locationLabel(target)}: ${receiptStockPreview(balanceAt(selectedPart, target.id), quantityValue, selectedPart.unit)}`}
            </p>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {confirmation && (
            <div className="workshop-success workshop-form-message">
              Inlevererat: {formatQuantity(confirmation.quantity, confirmedPart?.unit)}{" "}
              {confirmedPart
                ? `${confirmedPart.article_number} ${confirmedPart.name}`
                : "artikel"}
              {confirmation.lots && ` (${formatLots(confirmation.lots, trackingOf(confirmedPart))})`}
              {confirmation.orderNumber
                ? ` direkt till arbetsorder ${confirmation.orderNumber}.`
                : ` till ${placeName(confirmation.locationId)}.`}
              {confirmedPart &&
                !confirmation.orderNumber &&
                ` Saldo där nu: ${formatQuantity(balanceAt(confirmedPart, confirmation.locationId), confirmedPart.unit)}.`}
            </div>
          )}

          <button
            className="panel-primary-button"
            type="submit"
            disabled={saving || !selectedPart || quantityValue === null || !locationId || Boolean(lotReq.problem)}
          >
            {saving ? "Registrerar..." : "Registrera inleverans"}
          </button>
        </form>
      )}

      <div className="list-section">
        <h2>Registrerade inleveranser</h2>

        {receipts.length === 0 ? (
          <p>Inga inleveranser har registrerats ännu.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Tidpunkt</th>
                  <th>Artikel</th>
                  <th>Antal</th>
                  <th>Plats</th>
                  <th>Referens</th>
                  <th>Registrerad av</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((item) => {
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
                      <td>
                        {formatQuantity(item.quantity, part?.unit)}
                        {item.lots && item.lots.length > 0 && (
                          <small className="part-row-description">{formatLots(item.lots, trackingOf(part))}</small>
                        )}
                      </td>
                      <td>{placeName(item.location_id)}</td>
                      <td>{item.reference || "–"}</td>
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

export default ReceiptsTab;
