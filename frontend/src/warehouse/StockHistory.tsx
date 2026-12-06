import { useEffect, useEffectEvent, useState } from "react";
import type { Part, StockLocation, StockMovement, WorkshopUser } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { MOVEMENT_LABELS, locationLabel } from "../shared/locations";
import { formatQuantity, formatSigned } from "../shared/quantities";
import { formatDateTime, userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";

export type MovementFilter = { part_id?: string; location_id?: string };

export type LoadMovements = (
  filter: MovementFilter,
  beforeSequence: number | null,
  limit: number,
) => Promise<StockMovement[]>;

type Props = {
  filter: MovementFilter;
  load: LoadMovements;
  partsById: Map<string, Part>;
  locationsById: Map<string, StockLocation>;
  currentUser: WorkshopUser;
  // Changes when stock may have changed (e.g. the parts were reloaded), so
  // the first page is fetched again.
  version: unknown;
};

const PAGE = 25;

// A lot in the ledger, by how the part is traced now (it may have changed).
const LOT_LABELS = { batch: "Batch", serial: "Serienr", none: "Nr" } as const;

type Loaded = { key: string; rows: StockMovement[]; more: boolean; error: string };

// The stock ledger for a part or a location, newest first, a page at a time.
function StockHistory({ filter, load, partsById, locationsById, currentUser, version }: Props) {
  const userDirectory = useUserDirectory();
  const key = `${filter.part_id ?? ""}|${filter.location_id ?? ""}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadFirst = useEffectEvent(() => load(filter, null, PAGE));
  useEffect(() => {
    let cancelled = false;
    loadFirst()
      .then((rows) => {
        if (!cancelled) setLoaded({ key, rows, more: rows.length === PAGE, error: "" });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded({ key, rows: [], more: false, error: workshopErrorMessage(err, "Kunde inte hämta historiken.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, version]);

  const current = loaded && loaded.key === key ? loaded : null;

  async function loadMore() {
    const oldest = current?.rows.at(-1);
    if (!current || !oldest) return;
    setLoadingMore(true);
    try {
      const last = oldest.sequence;
      const rows = await load(filter, last, PAGE);
      setLoaded({ ...current, rows: [...current.rows, ...rows], more: rows.length === PAGE });
    } catch (err) {
      setLoaded({ ...current, error: workshopErrorMessage(err, "Kunde inte hämta historiken.") });
    } finally {
      setLoadingMore(false);
    }
  }

  if (!current) return <p className="part-picker-hint">Hämtar historiken...</p>;

  return (
    <>
      {current.error && <div className="document-error workshop-form-message">{current.error}</div>}
      {current.rows.length === 0 && !current.error ? (
        <p className="part-picker-hint">Inga lagerrörelser ännu.</p>
      ) : (
        <div className="users-table-wrap">
          <table className="users-table">
            <thead>
              <tr>
                <th>Tidpunkt</th>
                <th>Händelse</th>
                {!filter.part_id && <th>Artikel</th>}
                {!filter.location_id && <th>Plats</th>}
                <th className="num">Antal</th>
                <th className="num">Saldo efter</th>
                <th>Av</th>
              </tr>
            </thead>
            <tbody>
              {current.rows.map((row) => {
                const part = partsById.get(row.part_id);
                const location = locationsById.get(row.location_id);
                return (
                  <tr key={row.id}>
                    <td>{formatDateTime(row.created_at)}</td>
                    <td>
                      {MOVEMENT_LABELS[row.kind] ?? row.kind}
                      {row.lot_number && (
                        <small className="part-row-description">
                          {LOT_LABELS[part?.tracking ?? "none"]} {row.lot_number}
                        </small>
                      )}
                    </td>
                    {!filter.part_id && (
                      <td>
                        {part ? (
                          <>
                            <strong>{part.article_number}</strong> {part.name}
                          </>
                        ) : (
                          "Okänd artikel"
                        )}
                      </td>
                    )}
                    {!filter.location_id && <td>{location ? locationLabel(location) : "Okänd plats"}</td>}
                    <td className="num">{formatSigned(row.quantity)}</td>
                    <td className={`num ${row.balance_after < 0 ? "workshop-diff negative" : ""}`}>
                      {formatQuantity(row.balance_after, part?.unit)}
                    </td>
                    <td>{row.user_id ? userLabel(row.user_id, currentUser, userDirectory) : "Systemet"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {current.more && (
        <button type="button" className="refresh-documents" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? "Hämtar..." : "Visa äldre"}
        </button>
      )}
    </>
  );
}

export default StockHistory;
