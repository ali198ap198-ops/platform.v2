import { useApiQuery } from "../api/query";
import type { LotTrace } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { MOVEMENT_LABELS } from "../shared/locations";
import { formatQuantity, formatSigned } from "../shared/quantities";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import type { WorkshopUser } from "../shared/types";

type Props = {
  lotId: string;
  unit: string;
  currentUser: WorkshopUser;
  onClose: () => void;
};

/**
 * Spårning: where a batch or serial number came from (receipt and its
 * delivery note), where it is now, and which jobs, customers and machines
 * it went to. What a recall or a warranty claim asks.
 */
function LotTracePanel({ lotId, unit, currentUser, onClose }: Props) {
  const userDirectory = useUserDirectory();
  const trace = useApiQuery<LotTrace>(`/workshop/stock-lots/${lotId}/trace`);
  const data = trace.data;
  const customers = data
    ? [...new Set(data.events.filter((event) => event.customer_name).map((event) => event.customer_name))]
    : [];

  return (
    <section className="panel-card lot-trace" aria-label="Spårning">
      <div className="workshop-list-heading">
        <h3>Spårning{data ? ` – ${data.lot.number}` : ""}</h3>
        <button type="button" className="link-button" onClick={onClose}>
          Stäng
        </button>
      </div>
      {trace.error ? (
        <div className="notice error">{workshopErrorMessage(trace.error, "Kunde inte hämta spårningen.")}</div>
      ) : !data ? (
        <p className="part-picker-hint">Hämtar spårningen...</p>
      ) : (
        <>
          <p>
            <strong>
              {data.lot.article_number} {data.lot.part_name}
            </strong>
            {data.lot.best_before ? ` · bäst före ${data.lot.best_before}` : ""}
          </p>
          <p className="part-picker-hint">
            {data.lot.balances.length
              ? `Finns nu: ${data.lot.balances
                  .map((balance) => `${balance.location_code} ${formatQuantity(balance.quantity, unit)}`)
                  .join(", ")}.`
              : "Finns inte längre i lager."}
            {customers.length > 0 && ` Har gått till: ${customers.join(", ")}.`}
          </p>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Tidpunkt</th>
                  <th>Händelse</th>
                  <th>Plats</th>
                  <th>Antal</th>
                  <th>Jobb, kund och maskin</th>
                  <th>Av</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatDateTime(event.created_at)}</td>
                    <td>
                      {MOVEMENT_LABELS[event.kind as keyof typeof MOVEMENT_LABELS] ?? event.kind}
                      {event.reference && <div className="part-picker-hint">Ref. {event.reference}</div>}
                    </td>
                    <td>{event.location_code}</td>
                    <td>{formatSigned(event.quantity)}</td>
                    <td>
                      {event.order_number ? (
                        <>
                          Order {event.order_number}
                          {event.customer_name && ` · ${event.customer_name}`}
                          {event.machine_number && (
                            <div className="part-picker-hint">
                              {event.machine_number}
                              {event.machine_model ? ` ${event.machine_model}` : ""}
                            </div>
                          )}
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td>{userLabel(event.user_id, currentUser, userDirectory)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export default LotTracePanel;
