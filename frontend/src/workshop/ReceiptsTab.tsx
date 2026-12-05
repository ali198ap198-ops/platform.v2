import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Part, StockReceipt, StockReceiptCreate, WorkshopUser } from "./types";
import { workshopErrorMessage } from "./messages";
import { formatDateTime, userLabel } from "./utils";
import { useUserDirectory } from "./userDirectory";
import {
  MAX_RECEIPT_REFERENCE_LENGTH,
  newIdempotencyKey,
  normalizeReceiptReference,
  receiptStockPreview,
} from "./receipts";
import PartPicker from "./PartPicker";
import { formatQuantity, parseQuantity, quantityProblem, quantityStep } from "./quantities";

type Confirmation = {
  partId: string;
  quantity: number;
};

type ReceiptsTabProps = {
  parts: Part[];
  partsById: Map<string, Part>;
  receipts: StockReceipt[];
  currentUser: WorkshopUser;
  canManage: boolean;
  // idempotencyKey is the same for retries of one receipt.
  onCreate: (data: StockReceiptCreate, idempotencyKey: string) => Promise<void>;
};

function ReceiptsTab({
  parts,
  partsById,
  receipts,
  currentUser,
  canManage,
  onCreate,
}: ReceiptsTabProps) {
  const userDirectory = useUserDirectory();
  const [partId, setPartId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const quantityRef = useRef<HTMLInputElement>(null);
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
  const quantityValue = parseQuantity(quantity, selectedPart);

  function selectPart(part: Part | null) {
    idempotencyKeyRef.current = null;
    setPartId(part?.id ?? null);
    setError("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPart || quantityValue === null || saving) return;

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
        },
        idempotencyKeyRef.current,
      );
      idempotencyKeyRef.current = null;
      setConfirmation({ partId: selectedPart.id, quantity: quantityValue });
      setPartId(null);
      setQuantity("");
      setReference("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera inleveransen."));
    } finally {
      setSaving(false);
    }
  }

  // Looked up after the refresh, so the stock shown includes the receipt.
  const confirmedPart = confirmation ? partsById.get(confirmation.partId) : undefined;

  return (
    <>
      {canManage && (
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Registrera inleverans</h2>
          <p className="part-picker-hint">
            Registrera material som har kommit in. Lagersaldot ökar direkt och
            inleveransen sparas med vem som registrerade den.
          </p>

          <div className="user-form-grid">
            {/* Not a <label>: the picker contains buttons. */}
            <div className="workshop-field">
              <span>Artikel</span>
              <PartPicker
                parts={parts}
                selectedPart={selectedPart}
                onSelect={selectPart}
                disabled={saving}
              />
            </div>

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
                  idempotencyKeyRef.current = null;
                  setQuantity(event.target.value);
                }}
                disabled={saving || !selectedPart}
                required
              />
            </label>

            <label>
              Referens (valfri)
              <input
                className="user-role-select"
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

          {selectedPart && quantity.trim() !== "" && quantityValue === null && (
            <div className="workshop-warning workshop-form-message">
              {quantityProblem(quantity, selectedPart)}
            </div>
          )}
          {selectedPart && quantityValue !== null && (
            <p className="part-picker-hint">
              {receiptStockPreview(selectedPart.stock_quantity, quantityValue, selectedPart.unit)}
            </p>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {confirmation && (
            <div className="workshop-success workshop-form-message">
              Inlevererat: {formatQuantity(confirmation.quantity, confirmedPart?.unit)}{" "}
              {confirmedPart
                ? `${confirmedPart.article_number} ${confirmedPart.name}`
                : "artikel"}
              .
              {confirmedPart &&
                ` Aktuellt saldo: ${formatQuantity(confirmedPart.stock_quantity, confirmedPart.unit)}.`}
            </div>
          )}

          <button
            className="user-primary-button"
            type="submit"
            disabled={saving || !selectedPart || quantityValue === null}
          >
            {saving ? "Registrerar..." : "Registrera inleverans"}
          </button>
        </form>
      )}

      <div className="users-list-section">
        <h2>Registrerade inleveranser</h2>

        {receipts.length === 0 ? (
          <p>Inga inleveranser har registrerats ännu.</p>
        ) : (
          <div className="users-table-wrap">
            <table className="users-table">
              <thead>
                <tr>
                  <th>Tidpunkt</th>
                  <th>Artikel</th>
                  <th>Antal</th>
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
                      <td>{formatQuantity(item.quantity, part?.unit)}</td>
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
