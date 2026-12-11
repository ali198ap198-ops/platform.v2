import { useState, type FormEvent } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import type {
  Part,
  PurchaseOrder,
  PurchaseOrderCreate,
  PurchaseSuggestion,
  Supplier,
  SupplierInput,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatQuantity, parseQuantity } from "../shared/quantities";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import PartPicker from "./PartPicker";
import {
  ORDER_STATUS_LABELS,
  ORDER_STATUS_PILL,
  fullyReceived,
  groupSuggestions,
  orderMailto,
  orderText,
  remaining,
  type SuggestionGroup,
} from "./purchasing";

type Section = "suggestions" | "orders" | "suppliers";

type Props = {
  parts: Part[];
  partsById: Map<string, Part>;
  currentUser: WorkshopUser;
  // May create suppliers and orders (MANAGE_PARTS or RECEIVE_GOODS).
  canPurchase: boolean;
  onOpenPart: (partId: string) => void;
  onReceive: () => void;
};

const json = (method: string, body?: unknown) => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

/**
 * Inköp: what to order (parts below their minimum, with what is already on
 * order counted), purchase orders to the suppliers, and the suppliers.
 * Receiving against an order happens under "Ta emot varor".
 */
function PurchasingTab({ parts, partsById, currentUser, canPurchase, onOpenPart, onReceive }: Props) {
  const [section, setSection] = useState<Section>("suggestions");
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  const suggestions = useApiQuery<PurchaseSuggestion[]>("/workshop/purchase-suggestions");
  const orders = useApiQuery<PurchaseOrder[]>("/workshop/purchase-orders");
  const suppliers = useApiQuery<Supplier[]>("/workshop/suppliers?include_archived=true");
  const supplierList = suppliers.data ?? [];
  const suppliersById = new Map(supplierList.map((supplier) => [supplier.id, supplier]));
  const openOrders = (orders.data ?? []).filter((order) => order.status === "draft" || order.status === "ordered");

  const sections: { id: Section; label: string }[] = [
    { id: "suggestions", label: `Att beställa${suggestions.data?.length ? ` (${suggestions.data.length})` : ""}` },
    { id: "orders", label: `Inköpsorder${openOrders.length ? ` (${openOrders.length})` : ""}` },
    { id: "suppliers", label: "Leverantörer" },
  ];

  function openOrder(orderId: string) {
    setOpenOrderId(orderId);
    setSection("orders");
  }

  return (
    <div className="purchasing">
      <div className="segmented" role="tablist" aria-label="Inköp">
        {sections.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            className={`segmented-button ${section === item.id ? "active" : ""}`}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {section === "suggestions" && (
        <SuggestionsSection
          query={suggestions}
          partsById={partsById}
          suppliers={supplierList}
          canPurchase={canPurchase}
          onOpenPart={onOpenPart}
          onCreated={openOrder}
          onSuppliers={() => setSection("suppliers")}
        />
      )}
      {section === "orders" &&
        (openOrderId ? (
          <OrderDetail
            key={openOrderId}
            orderId={openOrderId}
            parts={parts}
            partsById={partsById}
            suppliersById={suppliersById}
            currentUser={currentUser}
            canPurchase={canPurchase}
            onClose={() => setOpenOrderId(null)}
            onReceive={onReceive}
          />
        ) : (
          <OrderList
            orders={orders.data}
            error={orders.error}
            parts={parts}
            suppliers={supplierList}
            suppliersById={suppliersById}
            canPurchase={canPurchase}
            onOpen={openOrder}
          />
        ))}
      {section === "suppliers" && (
        <SuppliersSection suppliers={suppliers.data} error={suppliers.error} canPurchase={canPurchase} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- suggestions

function SuggestionsSection({
  query,
  partsById,
  suppliers,
  canPurchase,
  onOpenPart,
  onCreated,
  onSuppliers,
}: {
  query: ReturnType<typeof useApiQuery<PurchaseSuggestion[]>>;
  partsById: Map<string, Part>;
  suppliers: Supplier[];
  canPurchase: boolean;
  onOpenPart: (partId: string) => void;
  onCreated: (orderId: string) => void;
  onSuppliers: () => void;
}) {
  if (query.error) {
    return <div className="notice error">{workshopErrorMessage(query.error, "Kunde inte hämta beställningsförslagen.")}</div>;
  }
  if (!query.data) return <p className="part-picker-hint">Hämtar beställningsförslag...</p>;
  if (query.data.length === 0) {
    return (
      <section className="panel-card">
        <h2>Inget behöver beställas</h2>
        <p className="part-picker-hint">
          Alla artiklar med en miniminivå har tillräckligt i lager eller på väg. Sätt miniminivå, maxnivå och
          leverantör på artikelkortet så dyker artikeln upp här när den börjar ta slut.
        </p>
      </section>
    );
  }
  const groups = groupSuggestions(query.data);
  return (
    <>
      <p className="part-picker-hint">
        Artiklar under miniminivån. Det som redan är beställt räknas med, så inget beställs två gånger. Föreslaget
        antal fyller upp till maxnivån.
      </p>
      {suppliers.filter((supplier) => !supplier.archived_at).length === 0 && canPurchase && (
        <div className="notice">
          Lägg till era leverantörer först, och välj leverantör på artikelkortet.{" "}
          <button type="button" className="link-button" onClick={onSuppliers}>
            Lägg till leverantör
          </button>
        </div>
      )}
      {groups.map((group) => (
        <SuggestionGroupCard
          key={group.supplierId ?? "none"}
          group={group}
          partsById={partsById}
          suppliers={suppliers}
          canPurchase={canPurchase}
          onOpenPart={onOpenPart}
          onCreated={onCreated}
        />
      ))}
    </>
  );
}

function SuggestionGroupCard({
  group,
  partsById,
  suppliers,
  canPurchase,
  onOpenPart,
  onCreated,
}: {
  group: SuggestionGroup;
  partsById: Map<string, Part>;
  suppliers: Supplier[];
  canPurchase: boolean;
  onOpenPart: (partId: string) => void;
  onCreated: (orderId: string) => void;
}) {
  const client = useApiClient();
  // Quantities as typed, per part; unchecked parts are left out.
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(group.suggestions.map((item) => [item.part_id, String(item.suggested_quantity).replace(".", ",")])),
  );
  const [included, setIncluded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(group.suggestions.map((item) => [item.part_id, true])),
  );
  const [supplierId, setSupplierId] = useState(group.supplierId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const lines = group.suggestions
    .filter((item) => included[item.part_id])
    .map((item) => ({
      item,
      quantity: parseQuantity(quantities[item.part_id] ?? "", partsById.get(item.part_id) ?? { unit: item.unit, whole_units: true }, false),
    }));
  const valid = lines.length > 0 && lines.every((line) => line.quantity !== null && line.quantity > 0);

  async function createOrder() {
    if (!supplierId || !valid) return;
    setSaving(true);
    setError("");
    try {
      const payload: PurchaseOrderCreate = {
        supplier_id: supplierId,
        lines: lines.map((line) => ({ part_id: line.item.part_id, quantity: line.quantity as number })),
      };
      const order = (await client.request("/workshop/purchase-orders", json("POST", payload))) as PurchaseOrder;
      onCreated(order.id);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skapa inköpsordern."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel-card purchase-group">
      <div className="workshop-list-heading">
        <h2>{group.supplierName ?? "Ingen leverantör vald"}</h2>
      </div>
      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {canPurchase && <th aria-label="Ta med" />}
              <th>Artikel</th>
              <th>I lager</th>
              <th>På väg</th>
              <th>Min / max</th>
              <th>Beställ</th>
            </tr>
          </thead>
          <tbody>
            {group.suggestions.map((item) => (
              <tr key={item.part_id}>
                {canPurchase && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Ta med ${item.article_number}`}
                      checked={included[item.part_id] ?? false}
                      onChange={(event) => setIncluded({ ...included, [item.part_id]: event.target.checked })}
                    />
                  </td>
                )}
                <td>
                  <button type="button" className="link-button" onClick={() => onOpenPart(item.part_id)}>
                    {item.article_number}
                  </button>{" "}
                  {item.name}
                  {item.supplier_article_number && (
                    <span className="part-picker-hint"> · lev. nr {item.supplier_article_number}</span>
                  )}
                  {item.lead_time_days != null && (
                    <span className="part-picker-hint"> · {item.lead_time_days} dagar</span>
                  )}
                </td>
                <td>{formatQuantity(item.stock, item.unit)}</td>
                <td>{item.on_order ? formatQuantity(item.on_order, item.unit) : "–"}</td>
                <td>
                  {formatQuantity(item.min_level, item.unit)} / {item.max_level != null ? formatQuantity(item.max_level, item.unit) : "–"}
                </td>
                <td>
                  {canPurchase ? (
                    <input
                      className="panel-select quantity-input"
                      inputMode="decimal"
                      aria-label={`Antal ${item.article_number}`}
                      value={quantities[item.part_id] ?? ""}
                      disabled={!included[item.part_id]}
                      onChange={(event) => setQuantities({ ...quantities, [item.part_id]: event.target.value })}
                    />
                  ) : (
                    formatQuantity(item.suggested_quantity, item.unit)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canPurchase && (
        <div className="purchase-actions">
          {group.supplierId === null && (
            <label>
              Beställ från
              <select className="panel-select" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
                <option value="">Välj leverantör</option>
                {suppliers
                  .filter((supplier) => !supplier.archived_at)
                  .map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="button"
            disabled={saving || !supplierId || !valid}
            onClick={() => void createOrder()}
          >
            {saving ? "Skapar..." : `Skapa inköpsorder (${lines.length} rader)`}
          </button>
        </div>
      )}
      {!valid && lines.length > 0 && <p className="workshop-warning">Ange ett antal över noll på varje rad.</p>}
      {error && <div className="notice error">{error}</div>}
    </section>
  );
}

// --------------------------------------------------------------------- orders

function OrderList({
  orders,
  error,
  parts,
  suppliers,
  suppliersById,
  canPurchase,
  onOpen,
}: {
  orders: PurchaseOrder[] | undefined;
  error: unknown;
  parts: Part[];
  suppliers: Supplier[];
  suppliersById: Map<string, Supplier>;
  canPurchase: boolean;
  onOpen: (orderId: string) => void;
}) {
  const client = useApiClient();
  const [showClosed, setShowClosed] = useState(false);
  const [newSupplier, setNewSupplier] = useState("");
  const [firstPart, setFirstPart] = useState<Part | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  if (error) return <div className="notice error">{workshopErrorMessage(error, "Kunde inte hämta inköpsordrarna.")}</div>;
  if (!orders) return <p className="part-picker-hint">Hämtar inköpsorder...</p>;
  const shown = orders.filter((order) => showClosed || order.status === "draft" || order.status === "ordered");

  return (
    <section className="panel-card">
      <div className="workshop-list-heading">
        <h2>Inköpsorder</h2>
        <label className="checkbox-label">
          <input type="checkbox" checked={showClosed} onChange={(event) => setShowClosed(event.target.checked)} />
          Visa mottagna och makulerade
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="part-picker-hint">
          Inga öppna inköpsorder. Skapa en från "Att beställa", eller välj en leverantör nedan.
        </p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Nr</th>
                <th>Leverantör</th>
                <th>Status</th>
                <th>Rader</th>
                <th>Leverans</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((order) => (
                <tr key={order.id}>
                  <td>
                    <button type="button" className="link-button" onClick={() => onOpen(order.id)}>
                      {order.number}
                    </button>
                  </td>
                  <td>{suppliersById.get(order.supplier_id)?.name ?? "–"}</td>
                  <td>
                    <span className={`status-pill ${ORDER_STATUS_PILL[order.status]}`}>{ORDER_STATUS_LABELS[order.status]}</span>
                    {order.status === "ordered" && order.lines.some((line) => line.received_quantity > 0) && " · delvis mottagen"}
                  </td>
                  <td>{order.lines.length}</td>
                  <td>{order.expected_date ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canPurchase && (
        <form className="purchase-actions" onSubmit={createDraft}>
          <label>
            Ny inköpsorder till
            <select className="panel-select" value={newSupplier} onChange={(event) => setNewSupplier(event.target.value)}>
              <option value="">Välj leverantör</option>
              {suppliers
                .filter((supplier) => !supplier.archived_at)
                .map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name}
                  </option>
                ))}
            </select>
          </label>
          <PartPicker parts={parts} selectedPart={firstPart} onSelect={setFirstPart} />
          <button type="submit" className="button secondary" disabled={!newSupplier || !firstPart || creating}>
            {creating ? "Skapar..." : "Skapa utkast"}
          </button>
          {createError && <div className="notice error">{createError}</div>}
        </form>
      )}
    </section>
  );

  async function createDraft(event: FormEvent) {
    event.preventDefault();
    if (!newSupplier || !firstPart) return;
    setCreating(true);
    setCreateError("");
    try {
      const payload: PurchaseOrderCreate = { supplier_id: newSupplier, lines: [{ part_id: firstPart.id, quantity: 1 }] };
      const order = (await client.request("/workshop/purchase-orders", json("POST", payload))) as PurchaseOrder;
      onOpen(order.id);
    } catch (err) {
      setCreateError(workshopErrorMessage(err, "Kunde inte skapa inköpsordern."));
    } finally {
      setCreating(false);
    }
  }
}

type DraftLine = { partId: string; quantity: string };

function OrderDetail({
  orderId,
  parts,
  partsById,
  suppliersById,
  currentUser,
  canPurchase,
  onClose,
  onReceive,
}: {
  orderId: string;
  parts: Part[];
  partsById: Map<string, Part>;
  suppliersById: Map<string, Supplier>;
  currentUser: WorkshopUser;
  canPurchase: boolean;
  onClose: () => void;
  onReceive: () => void;
}) {
  const client = useApiClient();
  const userDirectory = useUserDirectory();
  const query = useApiQuery<PurchaseOrder>(`/workshop/purchase-orders/${orderId}`);
  const order = query.data;
  // The draft's lines and details as edited; null until the user edits.
  const [lines, setLines] = useState<DraftLine[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [expected, setExpected] = useState<string | null>(null);
  const [adding, setAdding] = useState<Part | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  if (query.error) {
    return (
      <section className="panel-card">
        <div className="notice error">{workshopErrorMessage(query.error, "Kunde inte hämta inköpsordern.")}</div>
        <button type="button" className="link-button" onClick={onClose}>
          Tillbaka
        </button>
      </section>
    );
  }
  if (!order) return <p className="part-picker-hint">Hämtar inköpsordern...</p>;

  const supplier = suppliersById.get(order.supplier_id);
  const isDraft = order.status === "draft";
  const editable = canPurchase && (isDraft || order.status === "ordered");
  const shownLines: DraftLine[] =
    lines ?? order.lines.map((line) => ({ partId: line.part_id, quantity: String(line.quantity).replace(".", ",") }));
  const parsed = shownLines.map((line) => {
    const part = partsById.get(line.partId);
    return { ...line, part, value: part ? parseQuantity(line.quantity, part, false) : null };
  });
  const linesValid = parsed.length > 0 && parsed.every((line) => line.value !== null && line.value > 0);
  const dirty = lines !== null || note !== null || expected !== null;
  const mailto = orderMailto(order, supplier, partsById);
  const person = (id: string | null) => (id ? userLabel(id, currentUser, userDirectory) : "–");

  async function act(path: string, body?: unknown, method = "POST") {
    setBusy(true);
    setError("");
    try {
      await client.request(path, json(method, body));
      setLines(null);
      setNote(null);
      setExpected(null);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Det gick inte. Försök igen."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const body: Record<string, unknown> = {};
    if (lines !== null && isDraft) {
      body.lines = parsed.map((line) => ({ part_id: line.partId, quantity: line.value }));
    }
    if (note !== null) body.note = note.trim() || null;
    if (expected !== null) body.expected_date = expected || null;
    return act(`/workshop/purchase-orders/${order!.id}`, body, "PATCH");
  }

  async function placeOrder() {
    if (dirty && !(await save())) return;
    await act(`/workshop/purchase-orders/${order!.id}/order`);
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(orderText(order!, supplier, partsById));
      setCopied(true);
    } catch {
      setError("Kunde inte kopiera. Markera texten och kopiera själv.");
    }
  }

  return (
    <section className="panel-card purchase-order">
      <div className="workshop-list-heading">
        <h2>
          Inköpsorder {order.number} · {supplier?.name ?? "–"}
        </h2>
        <button type="button" className="link-button" onClick={onClose}>
          Alla inköpsorder
        </button>
      </div>
      <p>
        <span className={`status-pill ${ORDER_STATUS_PILL[order.status]}`}>{ORDER_STATUS_LABELS[order.status]}</span>{" "}
        <span className="part-picker-hint">
          Skapad {formatDateTime(order.created_at)} av {person(order.created_by)}
          {order.ordered_at && ` · beställd ${formatDateTime(order.ordered_at)} av ${person(order.ordered_by)}`}
          {order.closed_at && ` · stängd ${formatDateTime(order.closed_at)} av ${person(order.closed_by)}`}
        </span>
      </p>

      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Artikel</th>
              <th>Lev. nr</th>
              <th>Beställt</th>
              {!isDraft && <th>Mottaget</th>}
              {!isDraft && <th>Kvar</th>}
              {isDraft && editable && <th aria-label="Ta bort" />}
            </tr>
          </thead>
          <tbody>
            {parsed.map((line, index) => {
              const saved = order.lines.find((item) => item.part_id === line.partId);
              const unit = line.part?.unit ?? "st";
              return (
                <tr key={line.partId}>
                  <td>
                    {line.part?.article_number ?? "?"} {line.part?.name ?? ""}
                  </td>
                  <td>{line.part?.supplier_article_number ?? "–"}</td>
                  <td>
                    {isDraft && editable ? (
                      <input
                        className="panel-select quantity-input"
                        inputMode="decimal"
                        aria-label={`Antal ${line.part?.article_number ?? ""}`}
                        value={line.quantity}
                        onChange={(event) =>
                          setLines(shownLines.map((item, at) => (at === index ? { ...item, quantity: event.target.value } : item)))
                        }
                      />
                    ) : (
                      formatQuantity(saved?.quantity ?? 0, unit)
                    )}
                  </td>
                  {!isDraft && <td>{formatQuantity(saved?.received_quantity ?? 0, unit)}</td>}
                  {!isDraft && <td>{saved ? formatQuantity(remaining(saved), unit) : "–"}</td>}
                  {isDraft && editable && (
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        disabled={shownLines.length === 1}
                        onClick={() => setLines(shownLines.filter((_, at) => at !== index))}
                      >
                        Ta bort
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {isDraft && editable && (
        <div className="purchase-actions">
          <PartPicker parts={parts.filter((part) => !shownLines.some((line) => line.partId === part.id))} selectedPart={adding} onSelect={setAdding} />
          <button
            type="button"
            className="button secondary"
            disabled={!adding}
            onClick={() => {
              if (!adding) return;
              setLines([...shownLines, { partId: adding.id, quantity: "1" }]);
              setAdding(null);
            }}
          >
            Lägg till rad
          </button>
        </div>
      )}

      {editable ? (
        <div className="panel-form-grid">
          <label>
            Önskat leveransdatum
            <input
              type="date"
              className="panel-select"
              value={expected ?? order.expected_date ?? ""}
              onChange={(event) => setExpected(event.target.value)}
            />
          </label>
          <label>
            Meddelande till leverantören
            <input
              className="panel-select"
              value={note ?? order.note ?? ""}
              placeholder="T.ex. leveransadress eller godsmärkning"
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </div>
      ) : (
        (order.note || order.expected_date) && (
          <p className="part-picker-hint">
            {order.expected_date && `Önskat leveransdatum ${order.expected_date}. `}
            {order.note}
          </p>
        )
      )}

      {!linesValid && <p className="workshop-warning">Ange ett antal över noll på varje rad.</p>}
      {error && <div className="notice error">{error}</div>}

      {canPurchase && (
        <div className="purchase-actions">
          {dirty && (
            <button type="button" className="button secondary" disabled={busy || !linesValid} onClick={() => void save()}>
              Spara ändringar
            </button>
          )}
          {isDraft && (
            <button type="button" className="button" disabled={busy || !linesValid} onClick={() => void placeOrder()}>
              Markera som beställd
            </button>
          )}
          {order.status === "ordered" && (
            <>
              <button type="button" className="button" onClick={onReceive}>
                Ta emot varor
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void act(`/workshop/purchase-orders/${order.id}/close`)}
              >
                {fullyReceived(order) ? "Klarmarkera" : "Stäng (resten kommer inte)"}
              </button>
            </>
          )}
          {(isDraft || (order.status === "ordered" && order.lines.every((line) => line.received_quantity === 0))) && (
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => void act(`/workshop/purchase-orders/${order.id}/cancel`)}
            >
              Makulera
            </button>
          )}
        </div>
      )}

      {(isDraft || order.status === "ordered") && (
        <details className="purchase-send" open={!isDraft}>
          <summary>Skicka till leverantören</summary>
          <p className="part-picker-hint">
            Fältkoll skickar inget själv. Öppna ett mejl med beställningen, eller kopiera texten till leverantörens
            webbshop.
          </p>
          <pre className="purchase-text">{orderText(order, supplier, partsById)}</pre>
          <div className="purchase-actions">
            {mailto ? (
              <a className="button secondary" href={mailto}>
                Öppna mejl till {supplier?.email}
              </a>
            ) : (
              <span className="part-picker-hint">Leverantören har ingen e-postadress.</span>
            )}
            <button type="button" className="button secondary" onClick={() => void copyText()}>
              {copied ? "Kopierad" : "Kopiera text"}
            </button>
          </div>
        </details>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ suppliers

const EMPTY_SUPPLIER = { name: "", customer_number: "", email: "", phone: "", notes: "" };
type SupplierDraft = typeof EMPTY_SUPPLIER;

function supplierPayload(draft: SupplierDraft): SupplierInput {
  const clean = (value: string) => value.trim() || null;
  return {
    name: draft.name.trim(),
    customer_number: clean(draft.customer_number),
    email: clean(draft.email),
    phone: clean(draft.phone),
    notes: clean(draft.notes),
  };
}

function SuppliersSection({
  suppliers,
  error,
  canPurchase,
}: {
  suppliers: Supplier[] | undefined;
  error: unknown;
  canPurchase: boolean;
}) {
  const client = useApiClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<SupplierDraft>(EMPTY_SUPPLIER);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  if (error) return <div className="notice error">{workshopErrorMessage(error, "Kunde inte hämta leverantörerna.")}</div>;
  if (!suppliers) return <p className="part-picker-hint">Hämtar leverantörer...</p>;
  const shown = suppliers.filter((supplier) => showArchived || !supplier.archived_at);

  function startEdit(supplier: Supplier | null) {
    setMessage("");
    setEditing(supplier ? supplier.id : "new");
    setDraft(
      supplier
        ? {
            name: supplier.name,
            customer_number: supplier.customer_number ?? "",
            email: supplier.email ?? "",
            phone: supplier.phone ?? "",
            notes: supplier.notes ?? "",
          }
        : EMPTY_SUPPLIER,
    );
  }

  async function send(path: string, method: string, body: SupplierInput) {
    setBusy(true);
    setMessage("");
    try {
      await client.request(path, json(method, body));
      setEditing(null);
    } catch (err) {
      setMessage(workshopErrorMessage(err, "Kunde inte spara leverantören."));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.name.trim()) return;
    if (editing === "new") void send("/workshop/suppliers", "POST", supplierPayload(draft));
    else if (editing) void send(`/workshop/suppliers/${editing}`, "PATCH", supplierPayload(draft));
  }

  const form = (
    <form className="part-card-form" onSubmit={submit}>
      <div className="panel-form-grid">
        <label>
          Namn
          <input className="panel-select" value={draft.name} required onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <label>
          Vårt kundnummer hos dem
          <input
            className="panel-select"
            value={draft.customer_number}
            onChange={(event) => setDraft({ ...draft, customer_number: event.target.value })}
          />
        </label>
        <label>
          E-post för beställningar
          <input
            className="panel-select"
            type="email"
            value={draft.email}
            onChange={(event) => setDraft({ ...draft, email: event.target.value })}
          />
        </label>
        <label>
          Telefon
          <input className="panel-select" value={draft.phone} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} />
        </label>
        <label>
          Anteckning
          <input
            className="panel-select"
            value={draft.notes}
            placeholder="T.ex. fraktfritt över 2 000 kr"
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
        </label>
      </div>
      <div className="purchase-actions">
        <button type="submit" className="button" disabled={busy || !draft.name.trim()}>
          {busy ? "Sparar..." : "Spara"}
        </button>
        <button type="button" className="link-button" onClick={() => setEditing(null)}>
          Avbryt
        </button>
      </div>
    </form>
  );

  return (
    <section className="panel-card">
      <div className="workshop-list-heading">
        <h2>Leverantörer</h2>
        <label className="checkbox-label">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Visa arkiverade
        </label>
      </div>
      {message && <div className="notice error">{message}</div>}
      {canPurchase && editing !== "new" && (
        <button type="button" className="button secondary" onClick={() => startEdit(null)}>
          Ny leverantör
        </button>
      )}
      {editing === "new" && form}
      {shown.length === 0 ? (
        <p className="part-picker-hint">Inga leverantörer än.</p>
      ) : (
        <ul className="supplier-list">
          {shown.map((supplier) => (
            <li key={supplier.id}>
              {editing === supplier.id ? (
                form
              ) : (
                <>
                  <div>
                    <strong>{supplier.name}</strong>
                    {supplier.archived_at && <span className="part-picker-hint"> · arkiverad</span>}
                    <div className="part-picker-hint">
                      {[
                        supplier.customer_number && `Kundnr ${supplier.customer_number}`,
                        supplier.email,
                        supplier.phone,
                        supplier.notes,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Inga kontaktuppgifter"}
                    </div>
                  </div>
                  {canPurchase && (
                    <div className="purchase-actions">
                      {!supplier.archived_at && (
                        <button type="button" className="link-button" onClick={() => startEdit(supplier)}>
                          Ändra
                        </button>
                      )}
                      <button
                        type="button"
                        className="link-button"
                        disabled={busy}
                        onClick={() =>
                          void send(`/workshop/suppliers/${supplier.id}`, "PATCH", { archived: !supplier.archived_at })
                        }
                      >
                        {supplier.archived_at ? "Återställ" : "Arkivera"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default PurchasingTab;
