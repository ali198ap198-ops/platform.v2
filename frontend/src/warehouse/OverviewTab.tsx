import { useMemo } from "react";
import { Download } from "lucide-react";
import DownloadButton from "../shared/DownloadButton";
import { REPORT_FORMATS, type ReportFormat } from "../shared/download";
import type {
  Part,
  PartWithdrawal,
  Reconciliation,
  StockCountSummary,
  StockLocation,
  StockLot,
  WorkOrder,
  WorkshopUser,
} from "../shared/types";
import { formatDateTime, formatDifference, indexById, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import { formatNumber, formatQuantity } from "../shared/quantities";
import { balanceAt, flaggedLocations, KIND_LABELS, locationLabel } from "../shared/locations";
import { EXPIRY_WARNING_DAYS, expiryState, todayIso } from "../shared/lots";
import {
  LATEST_WITHDRAWALS_LIMIT,
  latestWithdrawals,
  lowStockParts,
  openWorkOrders,
  pendingReconciliations,
  withdrawalCountByWorkOrder,
} from "./overview";

export type OverviewTarget =
  | "withdrawals"
  | "work-orders"
  | "parts"
  | "purchasing"
  | "reconciliations"
  | "stock-counts"
  | "locations";

type OverviewTabProps = {
  workOrders: WorkOrder[];
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  withdrawals: PartWithdrawal[];
  reconciliations: Reconciliation[];
  stockCounts: StockCountSummary[];
  // Lots in stock with a best-before date within EXPIRY_WARNING_DAYS (or
  // passed), first expired first.
  expiringLots: StockLot[];
  currentUser: WorkshopUser;
  onNavigate: (target: OverviewTarget) => void;
  // The stock value list as a CSV or Excel file; resolves to a File.
  stockValue: (format: ReportFormat) => Promise<unknown>;
};

// Lists on the overview are short; the full lists are one click away.
const LIST_LIMIT = 8;

function partText(partsById: Map<string, Part>, partId: string) {
  const part = partsById.get(partId);
  return part ? (
    <>
      <strong>{part.article_number}</strong> {part.name}
    </>
  ) : (
    "Okänd artikel"
  );
}

function OverviewTab({
  workOrders,
  parts,
  partsById,
  locations,
  withdrawals,
  reconciliations,
  stockCounts,
  expiringLots,
  currentUser,
  onNavigate,
  stockValue,
}: OverviewTabProps) {
  const today = todayIso();
  const userDirectory = useUserDirectory();

  const open = useMemo(() => openWorkOrders(workOrders), [workOrders]);
  const lowStock = useMemo(() => lowStockParts(parts), [parts]);
  const pending = useMemo(() => pendingReconciliations(reconciliations), [reconciliations]);
  const latest = useMemo(() => latestWithdrawals(withdrawals), [withdrawals]);
  const countByOrder = useMemo(() => withdrawalCountByWorkOrder(withdrawals), [withdrawals]);
  const workOrdersById = useMemo(() => indexById(workOrders), [workOrders]);
  const toCount = useMemo(() => flaggedLocations(locations, parts), [locations, parts]);
  const inReview = stockCounts.filter((count) => count.status === "review").length;

  const cards: { label: string; value: number; hint: string; target: OverviewTarget; warn?: boolean }[] = [
    {
      label: "Under miniminivå",
      value: lowStock.length,
      hint: "Visa artiklar",
      target: "parts",
      warn: lowStock.length > 0,
    },
    {
      label: "Väntande avstämningar",
      value: pending.length,
      hint: "Visa avstämningar",
      target: "reconciliations",
      warn: pending.length > 0,
    },
    {
      label: "Inventeringar att godkänna",
      value: inReview,
      hint: "Visa inventeringar",
      target: "stock-counts",
      warn: inReview > 0,
    },
    {
      label: "Platser att inventera",
      value: toCount.length,
      hint: "Visa platser",
      target: "locations",
      warn: toCount.length > 0,
    },
  ];
  // Only what needs doing: a card with nothing to do is noise.
  const todo = cards.filter((card) => card.value > 0);

  return (
    <div className="workshop-overview">
      {todo.length === 0 && <p className="overview-calm">Allt ser bra ut. Inget behöver göras i lagret just nu.</p>}
      <div className="overview-cards">
        {todo.map((card) => (
          <button
            key={card.label}
            type="button"
            className={`overview-card ${card.warn ? "warn" : ""}`}
            onClick={() => onNavigate(card.target)}
          >
            <span className="overview-card-value">{card.value}</span>
            <span className="overview-card-label">{card.label}</span>
            <span className="overview-card-hint">{card.hint} →</span>
          </button>
        ))}
      </div>

      <div className="overview-sections">
        {expiringLots.length > 0 && (
          <section className="overview-section">
            <div className="overview-section-heading">
              <h3>Bäst före inom {EXPIRY_WARNING_DAYS} dagar</h3>
              <button type="button" className="overview-link" onClick={() => onNavigate("parts")}>
                Alla artiklar
              </button>
            </div>
            <p className="part-picker-hint">
              Uttag tar först den batch som går ut först. Utgångna batcher tas inte automatiskt.
            </p>
            <ul className="overview-list">
              {expiringLots.slice(0, LIST_LIMIT).map((lot) => {
                const expired = expiryState(lot.best_before, today) === "expired";
                return (
                  <li key={lot.id}>
                    <span>
                      <strong>{lot.article_number}</strong> {lot.part_name} · {lot.number}
                    </span>
                    <span className={`part-number-badge ${expired ? "danger" : "warn"}`}>
                      {expired ? "Utgånget" : "Bäst före"} {lot.best_before} ·{" "}
                      {lot.balances
                        .map((balance) => `${balance.location_code} ${formatNumber(balance.quantity)}`)
                        .join(", ")}
                    </span>
                  </li>
                );
              })}
            </ul>
            {expiringLots.length > LIST_LIMIT && (
              <p className="part-picker-hint">
                Visar {LIST_LIMIT} av {expiringLots.length} batcher.
              </p>
            )}
          </section>
        )}

        {toCount.length > 0 && (
          <section className="overview-section">
            <div className="overview-section-heading">
              <h3>Att inventera</h3>
              <button type="button" className="overview-link" onClick={() => onNavigate("reconciliations")}>
                Till avstämning
              </button>
            </div>
            <p className="part-picker-hint">
              Mer togs ut än systemet visade på platsen. Räkna artiklarna där och registrera en avstämning.
            </p>
            <ul className="overview-list">
              {toCount.slice(0, LIST_LIMIT).map(({ location, partIds }) => (
                <li key={location.id}>
                  <span>
                    {location.kind === "vehicle" ? `${KIND_LABELS.vehicle}: ` : ""}
                    <strong>{locationLabel(location)}</strong>
                  </span>
                  <span>
                    {partIds
                      .map((id) => partsById.get(id))
                      .filter((part): part is Part => part !== undefined)
                      .map(
                        (part) =>
                          `${part.article_number} (${formatQuantity(balanceAt(part, location.id), part.unit)})`,
                      )
                      .join(", ")}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {lowStock.length > 0 && (
        <section className="overview-section">
          <div className="overview-section-heading">
            <h3>Under miniminivå eller slut</h3>
            <button type="button" className="overview-link" onClick={() => onNavigate("purchasing")}>
              Beställ
            </button>
          </div>
          {lowStock.length === 0 ? (
            <p className="part-picker-hint">
              Inga artiklar ligger under sin miniminivå. Miniminivån sätts på artikelkortet.
            </p>
          ) : (
            <ul className="overview-list">
              {lowStock.slice(0, LIST_LIMIT).map((part) => (
                <li key={part.id}>
                  <span>
                    <strong>{part.article_number}</strong> {part.name}
                  </span>
                  <span className={`stock-pill ${part.stock_quantity <= 0 ? "empty" : ""}`}>
                    Saldo: {formatQuantity(part.stock_quantity, part.unit)}
                    {part.min_level !== null && ` (min ${formatQuantity(part.min_level, part.unit)})`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {lowStock.length > LIST_LIMIT && (
            <p className="part-picker-hint">
              Visar {LIST_LIMIT} av {lowStock.length} artiklar under miniminivå eller slut.
            </p>
          )}
        </section>
        )}

        {pending.length > 0 && (
        <section className="overview-section">
          <div className="overview-section-heading">
            <h3>Väntande avstämningar</h3>
            <button
              type="button"
              className="overview-link"
              onClick={() => onNavigate("reconciliations")}
            >
              Till avstämning
            </button>
          </div>
          {pending.length === 0 ? (
            <p className="part-picker-hint">Inga avstämningar väntar på granskning.</p>
          ) : (
            <ul className="overview-list">
              {pending.slice(0, LIST_LIMIT).map((item) => (
                <li key={item.id}>
                  <span>{partText(partsById, item.part_id)}</span>
                  <span className="overview-meta">
                    {item.expected_quantity} → {item.actual_quantity} (
                    {formatDifference(item.expected_quantity, item.actual_quantity)})
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        )}

        <section className="overview-section overview-section-wide">
          <div className="overview-section-heading">
            <h3>Senaste {LATEST_WITHDRAWALS_LIMIT} uttagen</h3>
            <button
              type="button"
              className="overview-link"
              onClick={() => onNavigate("withdrawals")}
            >
              Alla uttag
            </button>
          </div>
          {latest.length === 0 ? (
            <p className="part-picker-hint">Inga uttag har registrerats.</p>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table overview-table">
                <thead>
                  <tr>
                    <th>Tidpunkt</th>
                    <th>Arbetsorder</th>
                    <th>Artikel</th>
                    <th>Antal</th>
                    <th>Registrerad av</th>
                  </tr>
                </thead>
                <tbody>
                  {latest.map((item) => (
                    <tr key={item.id}>
                      <td>{formatDateTime(item.created_at)}</td>
                      <td>{workOrdersById.get(item.work_order_id)?.order_number ?? "–"}</td>
                      <td>{partText(partsById, item.part_id)}</td>
                      <td>{formatQuantity(item.quantity, partsById.get(item.part_id)?.unit ?? "st")}</td>
                      <td>{userLabel(item.user_id, currentUser, userDirectory)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overview-section overview-section-wide">
          <div className="overview-section-heading">
            <h3>Öppna arbetsordrar</h3>
            <button
              type="button"
              className="overview-link"
              onClick={() => onNavigate("work-orders")}
            >
              Alla arbetsordrar
            </button>
          </div>
          {open.length === 0 ? (
            <p className="part-picker-hint">Inga öppna arbetsordrar.</p>
          ) : (
            <ul className="overview-list">
              {open.slice(0, LIST_LIMIT).map((order) => (
                <li key={order.id}>
                  <span>
                    <strong>{order.order_number}</strong> {order.description}
                  </span>
                  <span className="overview-meta">
                    {countByOrder.get(order.id) ?? 0} uttag
                  </span>
                </li>
              ))}
            </ul>
          )}
          {open.length > LIST_LIMIT && (
            <p className="part-picker-hint">
              Visar {LIST_LIMIT} av {open.length} öppna arbetsordrar.
            </p>
          )}
        </section>

        <section className="overview-section">
          <div className="overview-section-heading">
            <h3>Lagervärde</h3>
          </div>
          <p className="part-picker-hint">
            Saldo per plats och artikel, värderat till dagens inköps- och försäljningspris.
          </p>
          <div className="download-row">
            {REPORT_FORMATS.map(({ format, label }) => (
              <DownloadButton key={format} fetchFile={() => stockValue(format)} fileName={`lagervarde.${format}`}>
                <Download size={16} /> Lagervärdeslista ({label})
              </DownloadButton>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

export default OverviewTab;
