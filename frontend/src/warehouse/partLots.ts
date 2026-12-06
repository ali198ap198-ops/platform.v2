import { createContext, useContext, useEffect, useEffectEvent, useState } from "react";
import { isTracked } from "../shared/lots";
import type { Part, StockLot } from "../shared/types";

export type LoadLots = (partId: string) => Promise<StockLot[]>;

// Provided by WorkshopPage: GET /workshop/parts/{id}/lots.
export const LotLoaderContext = createContext<LoadLots>(async () => []);

type Loaded = { partId: string | null; lots: StockLot[]; error: string };

/**
 * The part's batches or serial numbers in stock, for the forms and the
 * part card. Loaded again whenever the part is: WorkshopPage gives every
 * part a new object after each refresh, so a receipt or a withdrawal shows
 * at once. Empty for a part without lots.
 */
export function usePartLots(part: Part | null): { lots: StockLot[]; error: string } {
  const load = useContext(LotLoaderContext);
  const [loaded, setLoaded] = useState<Loaded>({ partId: null, lots: [], error: "" });
  const loadLots = useEffectEvent((partId: string) => load(partId));

  useEffect(() => {
    if (!part || !isTracked(part)) return;
    let cancelled = false;
    loadLots(part.id).then(
      (lots) => {
        if (!cancelled) setLoaded({ partId: part.id, lots, error: "" });
      },
      () => {
        if (!cancelled) setLoaded({ partId: part.id, lots: [], error: "Kunde inte hämta batcherna." });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [part]);

  if (!part || !isTracked(part) || loaded.partId !== part.id) return { lots: [], error: "" };
  return loaded;
}
