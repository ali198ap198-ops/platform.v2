import { useEffect, useState } from "react";
import { useApiQuery } from "../api/query";
import type { StockLot } from "../shared/types";

type Props = {
  // What is typed in the parts search.
  query: string;
  onTrace: (lot: StockLot) => void;
};

const DELAY_MS = 250;

/** Batch and serial numbers that contain what is typed in the parts
 * search, any part, with where they are now and a way to trace them. */
function LotSearchResults({ query, onTrace }: Props) {
  const text = query.trim();
  const [debounced, setDebounced] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(text), DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const path = debounced.length >= 2 ? `/workshop/stock-lots?q=${encodeURIComponent(debounced)}` : null;
  const found = useApiQuery<StockLot[]>(path);
  const lots = path ? (found.data ?? []) : [];
  if (lots.length === 0) return null;

  return (
    <div className="lot-search-results">
      <h3>Batch- och serienummer</h3>
      <ul>
        {lots.map((lot) => (
          <li key={lot.id}>
            <span>
              <strong>{lot.number}</strong> · {lot.article_number} {lot.part_name}
              <span className="part-picker-hint">
                {" "}
                {lot.balances.length
                  ? `Finns på ${lot.balances.map((balance) => balance.location_code).join(", ")}`
                  : "Inte i lager"}
              </span>
            </span>
            <button type="button" onClick={() => onTrace(lot)}>
              Spåra
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default LotSearchResults;
