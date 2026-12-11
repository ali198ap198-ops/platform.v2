import { useRef, useState } from "react";
import { useApiQuery } from "../api/query";
import type { Part, PurchaseOrder, StockLocation, StockReceiptCreate, Supplier } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { newIdempotencyKey } from "../api/idempotency";
import { formatQuantity, parseQuantity } from "../shared/quantities";
import { locationForPart } from "../shared/locations";
import { trackingOf } from "../shared/lots";
import LocationSelect from "./LocationSelect";
import { MAX_RECEIPT_REFERENCE_LENGTH, normalizeReceiptReference } from "./receipts";
import { remaining } from "./purchasing";

export type TrackedLine = {
  partId: string;
  quantity: number;
  reference: string;
  lineId: string;
  orderNumber: number;
};

type Props = {
  partsById: Map<string, Part>;
  locations: StockLocation[];
  onCreate: (data: StockReceiptCreate, idempotencyKey: string) => Promise<void>;
  // A line with batch or serial numbers is received in the form below,
  // where the lots are entered.
  onTracked: (line: TrackedLine) => void;
};

type Row = { quantity: string; locationId: string };

/**
 * Ta emot en leverans: pick the sent purchase order, check the delivery
 * note line by line (what came is filled in from what is still to come)
 * and receive every line at once. Each line is one receipt with the
 * delivery note number as its reference and the order line it is for.
 */
function DeliveryNotePanel({ partsById, locations, onCreate, onTracked }: Props) {
  const orders = useApiQuery<PurchaseOrder[]>("/workshop/purchase-orders?status=ordered");
  const suppliers = useApiQuery<Supplier[]>("/workshop/suppliers?include_archived=true");
  const [orderId, setOrderId] = useState("");
  const [reference, setReference] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  // One key per order line, kept until that line is registered, so a retry
  // after a lost answer does not receive it twice.
  const keys = useRef(new Map<string, string>());

  const open = orders.data ?? [];
  const supplierName = (id: string) => suppliers.data?.find((item) => item.id === id)?.name ?? "–";
  const order = open.find((item) => item.id === orderId);
  const lines = (order?.lines ?? []).filter((line) => remaining(line) > 0);

  function chooseOrder(id: string) {
    setOrderId(id);
    setDone("");
    setError("");
    keys.current.clear();
    const chosen = open.find((item) => item.id === id);
    const next: Record<string, Row> = {};
    for (const line of chosen?.lines ?? []) {
      const part = partsById.get(line.part_id);
      next[line.id] = {
        quantity: String(remaining(line)).replace(".", ","),
        locationId: part ? locationForPart(locations, part)?.id ?? "" : "",
      };
    }
    setRows(next);
  }

  const plain = lines.filter((line) => trackingOf(partsById.get(line.part_id) ?? null) === "none");
  const tracked = lines.filter((line) => trackingOf(partsById.get(line.part_id) ?? null) !== "none");
  const parsed = plain.map((line) => {
    const part = partsById.get(line.part_id) ?? null;
    const row = rows[line.id] ?? { quantity: "", locationId: "" };
    // Empty or 0: not in this delivery.
    const quantity = row.quantity.trim() === "" ? 0 : parseQuantity(row.quantity, part, true);
    return { line, part, row, quantity };
  });
  const invalid = parsed.some((item) => item.quantity === null || (item.quantity > 0 && !item.row.locationId));
  const toReceive = parsed.filter((item) => (item.quantity ?? 0) > 0);

  async function receiveAll() {
    if (!order || invalid || toReceive.length === 0) return;
    setSaving(true);
    setError("");
    setDone("");
    let received = 0;
    try {
      for (const item of toReceive) {
        const key = keys.current.get(item.line.id) ?? newIdempotencyKey();
        keys.current.set(item.line.id, key);
        await onCreate(
          {
            part_id: item.line.part_id,
            quantity: item.quantity as number,
            reference: normalizeReceiptReference(reference) ?? `Inköpsorder ${order.number}`,
            location_id: item.row.locationId,
            purchase_order_line_id: item.line.id,
          },
          key,
        );
        keys.current.delete(item.line.id);
        setRows((current) => ({ ...current, [item.line.id]: { ...item.row, quantity: "0" } }));
        received += 1;
      }
      setDone(
        `Tog emot ${received} ${received === 1 ? "rad" : "rader"} från inköpsorder ${order.number}.` +
          (tracked.length ? " Rader med batch- eller serienummer tas emot en i taget nedan." : ""),
      );
    } catch (err) {
      setError(
        (received ? `${received} rader togs emot. ` : "") +
          workshopErrorMessage(err, "Kunde inte ta emot leveransen. Försök igen: redan mottagna rader tas inte emot två gånger."),
      );
    } finally {
      setSaving(false);
    }
  }

  if (orders.error) {
    return <div className="notice error">{workshopErrorMessage(orders.error, "Kunde inte hämta inköpsordrarna.")}</div>;
  }
  if (open.length === 0) return null;

  return (
    <section className="panel-card delivery-note">
      <h2>Ta emot en leverans</h2>
      <p className="part-picker-hint">
        Välj inköpsordern och stäm av följesedeln rad för rad. Det som fortfarande väntas är ifyllt; ändra det som
        inte stämmer och sätt 0 på det som inte kom.
      </p>
      <div className="panel-form-grid">
        <label>
          Inköpsorder
          <select className="panel-select" value={orderId} onChange={(event) => chooseOrder(event.target.value)}>
            <option value="">Välj beställning</option>
            {open.map((item) => (
              <option key={item.id} value={item.id}>
                {item.number} · {supplierName(item.supplier_id)}
                {item.expected_date ? ` · väntas ${item.expected_date}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          Följesedelns nummer
          <input
            className="panel-select"
            value={reference}
            maxLength={MAX_RECEIPT_REFERENCE_LENGTH}
            placeholder={order ? `Inköpsorder ${order.number}` : "T.ex. FS-48812"}
            onChange={(event) => setReference(event.target.value)}
          />
        </label>
      </div>

      {order && lines.length === 0 && <p>Allt på den här ordern har kommit in.</p>}

      {plain.length > 0 && (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Artikel</th>
                <th>Väntas</th>
                <th>Kom</th>
                <th>Plats</th>
              </tr>
            </thead>
            <tbody>
              {parsed.map(({ line, part, row, quantity }) => (
                <tr key={line.id}>
                  <td>
                    {part?.article_number ?? "?"} {part?.name ?? ""}
                  </td>
                  <td>{formatQuantity(remaining(line), part?.unit ?? "st")}</td>
                  <td>
                    <input
                      className={`panel-select quantity-input ${quantity === null ? "invalid" : ""}`}
                      inputMode="decimal"
                      aria-label={`Kom ${part?.article_number ?? ""}`}
                      value={row.quantity}
                      disabled={saving}
                      onChange={(event) => {
                        keys.current.delete(line.id);
                        setRows({ ...rows, [line.id]: { ...row, quantity: event.target.value } });
                      }}
                    />
                    {quantity !== null && quantity > remaining(line) && (
                      <div className="part-picker-hint">Mer än beställt</div>
                    )}
                  </td>
                  <td>
                    <LocationSelect
                      locations={locations}
                      value={row.locationId}
                      onChange={(locationId) => {
                        keys.current.delete(line.id);
                        setRows({ ...rows, [line.id]: { ...row, locationId } });
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tracked.length > 0 && order && (
        <ul className="delivery-tracked">
          {tracked.map((line) => {
            const part = partsById.get(line.part_id);
            return (
              <li key={line.id}>
                <span>
                  {part?.article_number} {part?.name} · väntas {formatQuantity(remaining(line), part?.unit ?? "st")}
                </span>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() =>
                    onTracked({
                      partId: line.part_id,
                      quantity: remaining(line),
                      reference: reference.trim() || `Inköpsorder ${order.number}`,
                      lineId: line.id,
                      orderNumber: order.number,
                    })
                  }
                >
                  Ta emot med {trackingOf(part ?? null) === "serial" ? "serienummer" : "batchnummer"}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {invalid && <p className="workshop-warning">Kontrollera antal och plats på varje rad som kom.</p>}
      {error && <div className="notice error">{error}</div>}
      {done && <div className="notice success">{done}</div>}

      {plain.length > 0 && (
        <button
          type="button"
          className="panel-primary-button"
          disabled={saving || invalid || toReceive.length === 0}
          onClick={() => void receiveAll()}
        >
          {saving ? "Tar emot..." : `Ta emot ${toReceive.length} ${toReceive.length === 1 ? "rad" : "rader"}`}
        </button>
      )}
    </section>
  );
}

export default DeliveryNotePanel;
