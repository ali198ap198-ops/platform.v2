import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
  Part,
  PartWithdrawal,
  PartWithdrawalCreate,
  StockLocation,
  WithdrawalPurpose,
  WorkOrder,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import PartPicker from "./PartPicker";
import LocationSelect from "./LocationSelect";
import { balanceAt, locationForTaking, locationLabel } from "../shared/locations";
import { isClosed } from "../shared/jobLogic";
import { formatQuantity, parseQuantity, quantityProblem } from "../shared/quantities";
import { scanFeedback } from "../shared/scanFeedback";
import { QUICK_STEPS, PURPOSES, addToQuantity, orderLabel, purposeLabel } from "./quickWithdrawal";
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
import type { WorkOrderStatus } from "../shared/jobTypes";

type Confirmation = {
  partId: string;
  quantity: number;
  // Order number, or "Garanti/reklamation" / "Intern verkstad".
  orderNumber: string;
  locationId: string;
  // What was taken, as the backend chose it (first expired first).
  lots: DocumentLot[];
};

type WithdrawalsTabProps = {
  workOrders: WorkOrder[];
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  withdrawals: PartWithdrawal[];
  currentUser: WorkshopUser;
  canWithdraw: boolean;
  onCreate: (data: PartWithdrawalCreate) => Promise<PartWithdrawal>;
};

function WithdrawalsTab({
  workOrders,
  parts,
  partsById,
  locations,
  locationsById,
  withdrawals,
  currentUser,
  canWithdraw,
  onCreate,
}: WithdrawalsTabProps) {
  // Kept after a successful withdrawal: several parts are usually taken
  // for the same work order in a row.
  const userDirectory = useUserDirectory();
  // Material can only go onto a work order that is still open; completed
  // and invoiced orders are not offered (the server refuses them).
  const openOrders = workOrders.filter((order) => !isClosed(order.status as WorkOrderStatus));
  const [purpose, setPurpose] = useState<WithdrawalPurpose>("work_order");
  const [workOrderId, setWorkOrderId] = useState(
    openOrders.length === 1 ? (openOrders[0]?.id ?? "") : ""
  );
  const hasRecipient = purpose !== "work_order" || workOrderId !== "";
  const [partId, setPartId] = useState<string | null>(null);
  // Where the material is taken from: the user's van, else where the part
  // is kept. Set when the part is chosen; can be changed.
  const [locationId, setLocationId] = useState("");
  const [quantity, setQuantity] = useState("1");
  // The preset 1, untouched: the first quick button replaces it.
  const [freshQuantity, setFreshQuantity] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [lotDraft, setLotDraft] = useState<LotDraft>(EMPTY_LOT_DRAFT);

  const searchRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);

  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const { lots: knownLots } = usePartLots(selectedPart);
  const serial = trackingOf(selectedPart) === "serial";
  const typedQuantity = parseQuantity(quantity, selectedPart);
  const lotReq = selectedPart
    ? lotRequest(selectedPart, "take", lotDraft, typedQuantity, knownLots)
    : { lots: null, quantity: null, problem: null };
  // Serial numbers: one unit each, so the quantity is their count.
  const quantityValue = serial ? lotReq.quantity : typedQuantity;
  const quantityValid = quantityValue !== null;
  const today = todayIso();
  const source = locationsById.get(locationId);
  const available = selectedPart ? balanceAt(selectedPart, locationId) : 0;
  const exceedsStock = selectedPart !== null && quantityValue !== null && quantityValue > available;

  // Focus moves in layout effects, i.e. synchronously right after React
  // swaps the search field and the selected part. With a deferred focus
  // (requestAnimationFrame/useEffect), keys typed immediately after Enter
  // landed on <body> and were lost.
  useLayoutEffect(() => {
    if (canWithdraw && hasRecipient && !partId) {
      searchRef.current?.focus();
    }
  }, [canWithdraw, hasRecipient, partId]);

  useLayoutEffect(() => {
    if (partId) {
      quantityRef.current?.focus();
      quantityRef.current?.select();
    }
  }, [partId]);

  function selectPart(part: Part | null) {
    setPartId(part?.id ?? null);
    setLocationId(part ? locationForTaking(locations, part, currentUser.id)?.id ?? "" : "");
    setLotDraft(EMPTY_LOT_DRAFT);
    setError("");
  }

  // A GS1 code scanned into the picker names the batch or serial number.
  function scannedGs1(part: Part, gs1: Gs1, perScan: number) {
    setLotDraft(lotDraftFromGs1(gs1, trackingOf(part), "take"));
    if (trackingOf(part) !== "serial") setQuantity(String(gs1.count ?? perScan).replace(".", ","));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasRecipient || !selectedPart || quantityValue === null || !locationId || lotReq.problem || saving) return;

    const orderNumber = purpose === "work_order"
      ? `arbetsorder ${workOrders.find((order) => order.id === workOrderId)?.order_number ?? ""}`
      : purposeLabel(purpose);

    setSaving(true);
    setError("");
    setConfirmation(null);

    try {
      const withdrawal = await onCreate({
        part_id: selectedPart.id,
        purpose,
        work_order_id: purpose === "work_order" ? workOrderId : null,
        quantity: quantityValue,
        location_id: locationId,
        lots: lotReq.lots,
      });

      setConfirmation({
        partId: selectedPart.id,
        quantity: quantityValue,
        orderNumber,
        locationId,
        lots: withdrawal.lots ?? [],
      });
      setPartId(null);
      setLocationId("");
      setQuantity("1");
      setFreshQuantity(true);
      setLotDraft(EMPTY_LOT_DRAFT);
      scanFeedback(true);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera uttaget."));
    } finally {
      setSaving(false);
    }
  }

  const confirmedPart = confirmation ? partsById.get(confirmation.partId) : undefined;
  const workOrdersById = new Map(workOrders.map((order) => [order.id, order]));
  const placeName = (id: string) => {
    const location = locationsById.get(id);
    return location ? locationLabel(location) : "okänd plats";
  };

  return (
    <>
      {canWithdraw && (
        <form className="panel-card" onSubmit={handleSubmit}>
          <h2>Snabbuttag</h2>
          <p className="part-picker-hint">Skanna eller sök artikel, välj antal och vem det går till. Klart på tio sekunder.</p>

          <div className="segmented quick-purpose" role="radiogroup" aria-label="Uttaget går till">
            {PURPOSES.map((each) => (
              <button
                key={each}
                type="button"
                role="radio"
                aria-checked={purpose === each}
                aria-selected={purpose === each}
                onClick={() => {
                  setPurpose(each);
                  setConfirmation(null);
                }}
              >
                {purposeLabel(each)}
              </button>
            ))}
          </div>

          {purpose === "work_order" && openOrders.length === 0 ? (
            <p className="part-picker-hint">
              Det finns inga öppna arbetsordrar. Välj Garanti/reklamation eller Intern verkstad,
              eller be kontoret skapa en arbetsorder.
            </p>
          ) : (
            <div className="workshop-withdrawal-form">
              {purpose === "work_order" && (
              <label>
                Arbetsorder
                <select
                  className="panel-select"
                  value={workOrderId}
                  onChange={(event) => {
                    setWorkOrderId(event.target.value);
                    setConfirmation(null);
                  }}
                  required
                >
                  <option value="">Välj arbetsorder</option>
                  {openOrders.map((order) => (
                    <option key={order.id} value={order.id}>
                      {order.order_number}
                      {order.description ? ` – ${order.description}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              )}

              {/* Not a <label>: the picker contains buttons, and a label
                  would forward clicks on its text to "Byt artikel". */}
              <div className="workshop-field">
                <span>Artikel</span>
                <PartPicker
                  parts={parts}
                  selectedPart={selectedPart}
                  onSelect={selectPart}
                  inputRef={searchRef}
                  onGs1={scannedGs1}
                  disabled={saving || !hasRecipient}
                />
              </div>

              <label>
                Ta från
                <LocationSelect
                  locations={locations}
                  value={locationId}
                  part={selectedPart}
                  onChange={setLocationId}
                  disabled={saving || !selectedPart}
                />
              </label>

              {!serial && (
                <label>
                  Antal{selectedPart ? ` (${selectedPart.unit})` : ""}
                  <input
                    ref={quantityRef}
                    className="panel-select workshop-quantity"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={quantity}
                    onChange={(event) => {
                      setQuantity(event.target.value);
                      setFreshQuantity(false);
                    }}
                    disabled={saving || !selectedPart}
                    required
                  />
                </label>
              )}
              {!serial && (
                <div className="quick-steps" aria-label="Lägg till antal">
                  {QUICK_STEPS.map((step) => (
                    <button
                      key={step}
                      type="button"
                      className="button secondary"
                      disabled={saving || !selectedPart}
                      onClick={() => {
                        setQuantity(addToQuantity(quantity, step, selectedPart, freshQuantity));
                        setFreshQuantity(false);
                      }}
                    >
                      +{step}
                    </button>
                  ))}
                </div>
              )}

              {selectedPart && trackingOf(selectedPart) !== "none" && (
                <LotFields
                  part={selectedPart}
                  mode="take"
                  lots={knownLots}
                  locationId={locationId}
                  draft={lotDraft}
                  onChange={setLotDraft}
                  quantity={typedQuantity}
                  today={today}
                  disabled={saving}
                />
              )}
            </div>
          )}

          {!serial && typedQuantity === null && selectedPart && (
            <div className="workshop-warning workshop-form-message">
              {quantityProblem(quantity, selectedPart) || "Ange antal."}
            </div>
          )}
          {selectedPart && lotReq.problem && (!serial || lotDraft.serialText.trim() !== "" || lotDraft.serials.length > 0) && (
            <div className="workshop-warning workshop-form-message">{lotReq.problem}</div>
          )}
          {exceedsStock && selectedPart && source && (
            <div className="workshop-warning workshop-form-message">
              Antalet överstiger registrerat saldo på {locationLabel(source)} (
              {formatQuantity(available, selectedPart.unit)}). Uttaget registreras ändå, och platsen
              flaggas för inventering.
            </div>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {confirmation && (
            <div className="workshop-success workshop-form-message">
              Registrerat: {formatQuantity(confirmation.quantity, confirmedPart?.unit)}{" "}
              {confirmedPart
                ? `${confirmedPart.article_number} ${confirmedPart.name}`
                : "artikel"}{" "}
              {confirmation.lots.length > 0 &&
                `(${formatLots(confirmation.lots, trackingOf(confirmedPart))}) `}
              till {confirmation.orderNumber}, från {placeName(confirmation.locationId)}.
              {confirmedPart &&
                ` Saldo där nu: ${formatQuantity(balanceAt(confirmedPart, confirmation.locationId), confirmedPart.unit)}.`}
            </div>
          )}

          {(purpose !== "work_order" || openOrders.length > 0) && (
            <button
              className="panel-primary-button"
              type="submit"
              disabled={
                saving || !hasRecipient || !selectedPart || !quantityValid || !locationId || Boolean(lotReq.problem)
              }
            >
              {saving ? "Sparar..." : "Spara uttag"}
            </button>
          )}
        </form>
      )}

      <div className="list-section">
        <h2>Registrerade uttag</h2>

        {withdrawals.length === 0 ? (
          <p>Inga uttag har registrerats ännu.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Tidpunkt</th>
                  <th>Arbetsorder</th>
                  <th>Artikel</th>
                  <th>Antal</th>
                  <th>Plats</th>
                  <th>Registrerad av</th>
                </tr>
              </thead>
              <tbody>
                {withdrawals.map((item) => {
                  const part = partsById.get(item.part_id);
                  const order = workOrdersById.get(item.work_order_id);

                  return (
                    <tr key={item.id}>
                      <td>{formatDateTime(item.created_at)}</td>
                      <td>{order ? orderLabel(order.order_number) : "Okänd arbetsorder"}</td>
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

export default WithdrawalsTab;
