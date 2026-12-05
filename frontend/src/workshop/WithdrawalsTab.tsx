import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
  Part,
  PartWithdrawal,
  PartWithdrawalCreate,
  StockLocation,
  WorkOrder,
  WorkshopUser,
} from "./types";
import { workshopErrorMessage } from "./messages";
import { formatDateTime, userLabel } from "./utils";
import { useUserDirectory } from "./userDirectory";
import PartPicker from "./PartPicker";
import LocationSelect from "./LocationSelect";
import { balanceAt, locationForTaking, locationLabel } from "./locations";
import { formatQuantity, parseQuantity, quantityProblem, quantityStep } from "./quantities";

type Confirmation = {
  partId: string;
  quantity: number;
  orderNumber: string;
  locationId: string;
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
  onCreate: (data: PartWithdrawalCreate) => Promise<void>;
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
  const [workOrderId, setWorkOrderId] = useState(
    workOrders.length === 1 ? workOrders[0].id : ""
  );
  const [partId, setPartId] = useState<string | null>(null);
  // Where the material is taken from: the user's van, else where the part
  // is kept. Set when the part is chosen; can be changed.
  const [locationId, setLocationId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);

  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const quantityValue = parseQuantity(quantity, selectedPart);
  const quantityValid = quantityValue !== null;
  const source = locationsById.get(locationId);
  const available = selectedPart ? balanceAt(selectedPart, locationId) : 0;
  const exceedsStock = selectedPart !== null && quantityValue !== null && quantityValue > available;

  // Focus moves in layout effects, i.e. synchronously right after React
  // swaps the search field and the selected part. With a deferred focus
  // (requestAnimationFrame/useEffect), keys typed immediately after Enter
  // landed on <body> and were lost.
  useLayoutEffect(() => {
    if (canWithdraw && workOrderId && !partId) {
      searchRef.current?.focus();
    }
  }, [canWithdraw, workOrderId, partId]);

  useLayoutEffect(() => {
    if (partId) {
      quantityRef.current?.focus();
      quantityRef.current?.select();
    }
  }, [partId]);

  function selectPart(part: Part | null) {
    setPartId(part?.id ?? null);
    setLocationId(part ? locationForTaking(locations, part, currentUser.id)?.id ?? "" : "");
    setError("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workOrderId || !selectedPart || quantityValue === null || !locationId || saving) return;

    const orderNumber =
      workOrders.find((order) => order.id === workOrderId)?.order_number ?? "";

    setSaving(true);
    setError("");
    setConfirmation(null);

    try {
      await onCreate({
        part_id: selectedPart.id,
        work_order_id: workOrderId,
        quantity: quantityValue,
        location_id: locationId,
      });

      setConfirmation({
        partId: selectedPart.id,
        quantity: quantityValue,
        orderNumber,
        locationId,
      });
      setPartId(null);
      setLocationId("");
      setQuantity("1");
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
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Registrera materialuttag</h2>

          {workOrders.length === 0 ? (
            <p className="part-picker-hint">
              Det finns inga arbetsordrar. En kundadministratör behöver skapa en
              arbetsorder innan uttag kan registreras.
            </p>
          ) : (
            <div className="workshop-withdrawal-form">
              <label>
                Arbetsorder
                <select
                  className="user-role-select"
                  value={workOrderId}
                  onChange={(event) => {
                    setWorkOrderId(event.target.value);
                    setConfirmation(null);
                  }}
                  required
                >
                  <option value="">Välj arbetsorder</option>
                  {workOrders.map((order) => (
                    <option key={order.id} value={order.id}>
                      {order.order_number}
                      {order.description ? ` – ${order.description}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              {/* Not a <label>: the picker contains buttons, and a label
                  would forward clicks on its text to "Byt artikel". */}
              <div className="workshop-field">
                <span>Artikel</span>
                <PartPicker
                  parts={parts}
                  selectedPart={selectedPart}
                  onSelect={selectPart}
                  inputRef={searchRef}
                  disabled={saving || !workOrderId}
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

              <label>
                Antal{selectedPart ? ` (${selectedPart.unit})` : ""}
                <input
                  ref={quantityRef}
                  className="user-role-select workshop-quantity"
                  type="number"
                  min={0}
                  step={quantityStep(selectedPart)}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  disabled={saving || !selectedPart}
                  required
                />
              </label>
            </div>
          )}

          {!quantityValid && selectedPart && (
            <div className="workshop-warning workshop-form-message">
              {quantityProblem(quantity, selectedPart) || "Ange antal."}
            </div>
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
              på arbetsorder {confirmation.orderNumber}, från {placeName(confirmation.locationId)}.
              {confirmedPart &&
                ` Saldo där nu: ${formatQuantity(balanceAt(confirmedPart, confirmation.locationId), confirmedPart.unit)}.`}
            </div>
          )}

          {workOrders.length > 0 && (
            <button
              className="user-primary-button"
              type="submit"
              disabled={saving || !workOrderId || !selectedPart || !quantityValid || !locationId}
            >
              {saving ? "Registrerar..." : "Registrera uttag"}
            </button>
          )}
        </form>
      )}

      <div className="users-list-section">
        <h2>Registrerade uttag</h2>

        {withdrawals.length === 0 ? (
          <p>Inga uttag har registrerats ännu.</p>
        ) : (
          <div className="users-table-wrap">
            <table className="users-table">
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
                      <td>{order?.order_number ?? "Okänd arbetsorder"}</td>
                      <td>
                        {part ? (
                          <>
                            <strong>{part.article_number}</strong> {part.name}
                          </>
                        ) : (
                          "Okänd artikel"
                        )}
                      </td>
                      <td>{formatQuantity(item.quantity, part?.unit)}</td>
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
