import { useState, type FormEvent } from "react";
import type {
  Part,
  PartWithdrawal,
  WorkOrder,
  WorkOrderCreate,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";

type WorkOrdersTabProps = {
  workOrders: WorkOrder[];
  withdrawals: PartWithdrawal[];
  partsById: Map<string, Part>;
  currentUser: WorkshopUser;
  canManage: boolean;
  onCreate: (data: WorkOrderCreate) => Promise<void>;
};

function WorkOrdersTab({
  workOrders,
  withdrawals,
  partsById,
  currentUser,
  canManage,
  onCreate,
}: WorkOrdersTabProps) {
  const userDirectory = useUserDirectory();
  const [orderNumber, setOrderNumber] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const number = orderNumber.trim();
    if (!number) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await onCreate({
        order_number: number,
        description: description.trim() || null,
      });
      setSuccess(`Arbetsorder ${number} skapades.`);
      setOrderNumber("");
      setDescription("");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skapa arbetsordern."));
    } finally {
      setSaving(false);
    }
  }

  const selectedOrder = workOrders.find((order) => order.id === selectedId);
  const orderWithdrawals = selectedOrder
    ? withdrawals.filter((item) => item.work_order_id === selectedOrder.id)
    : [];

  return (
    <>
      {canManage && (
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Ny arbetsorder</h2>

          <div className="user-form-grid">
            <label>
              Arbetsordernummer
              <input
                className="user-role-select"
                value={orderNumber}
                onChange={(event) => setOrderNumber(event.target.value)}
                maxLength={100}
                required
              />
            </label>

            <label>
              Beskrivning (valfri)
              <input
                className="user-role-select"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
          </div>

          {error && <div className="document-error workshop-form-message">{error}</div>}
          {success && <div className="workshop-success workshop-form-message">{success}</div>}

          <button
            className="user-primary-button"
            type="submit"
            disabled={saving || !orderNumber.trim()}
          >
            {saving ? "Skapar..." : "Skapa arbetsorder"}
          </button>
        </form>
      )}

      <div className="users-list-section">
        <h2>Arbetsordrar</h2>

        {workOrders.length === 0 ? (
          <p>Inga arbetsordrar har registrerats ännu.</p>
        ) : (
          <div className="users-table-wrap">
            <table className="users-table">
              <thead>
                <tr>
                  <th>Nummer</th>
                  <th>Beskrivning</th>
                  <th>Status</th>
                  <th>Skapad</th>
                  <th>Uttag</th>
                </tr>
              </thead>
              <tbody>
                {workOrders.map((order) => {
                  const count = withdrawals.filter(
                    (item) => item.work_order_id === order.id
                  ).length;

                  return (
                    <tr
                      key={order.id}
                      className={selectedId === order.id ? "workshop-selected-row" : ""}
                    >
                      <td>
                        <strong>{order.order_number}</strong>
                      </td>
                      <td>{order.description || "–"}</td>
                      <td>{order.status === "open" ? "Öppen" : order.status}</td>
                      <td>{formatDateTime(order.created_at)}</td>
                      <td>
                        <div className="user-row-actions">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedId(selectedId === order.id ? null : order.id)
                            }
                          >
                            {selectedId === order.id ? "Dölj" : `Visa (${count})`}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedOrder && (
        <div className="users-list-section workshop-detail">
          <h2>Materialuttag för {selectedOrder.order_number}</h2>

          {orderWithdrawals.length === 0 ? (
            <p>Inga uttag har registrerats på arbetsordern.</p>
          ) : (
            <div className="users-table-wrap">
              <table className="users-table">
                <thead>
                  <tr>
                    <th>Tidpunkt</th>
                    <th>Artikel</th>
                    <th>Antal</th>
                    <th>Registrerad av</th>
                  </tr>
                </thead>
                <tbody>
                  {orderWithdrawals.map((item) => {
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
                        <td>{item.quantity}</td>
                        <td>{userLabel(item.user_id, currentUser, userDirectory)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default WorkOrdersTab;
