import { useEffect, useEffectEvent, useState, type FormEvent } from "react";
import type { ApiRequest, LotLine, StockLot } from "../shared/types";
import { bestBeforeText, duplicateNumber, expiryState, lotsAt, parseNumbers, todayIso } from "../shared/lots";
import { formatQuantity } from "../shared/quantities";
import type { StockPart } from "../shared/jobTypes";

export type LotQuestion = {
  part: StockPart;
  quantity: number;
  // Serial numbers are always asked for; a batch only when none within
  // its best-before date is where the material is taken from.
  kind: "serial" | "batch";
  // Where the material is taken from (the van or the shelf), if known.
  locationId: string | null;
};

type Props = {
  question: LotQuestion;
  apiRequest: ApiRequest;
  busy: boolean;
  onTake: (lots: LotLine[], quantity: number) => void;
  onCancel: () => void;
};

type Loaded = { partId: string; lots: StockLot[] } | null;

// Asks the technician which serial numbers (or which batch) they take:
// those in the van are one tap each, any other can be typed or scanned.
function LotPrompt({ question, apiRequest, busy, onTake, onCancel }: Props) {
  const { part, quantity, kind, locationId } = question;
  const [loaded, setLoaded] = useState<Loaded>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const today = todayIso();

  const loadLots = useEffectEvent(
    (partId: string) => apiRequest(`/workshop/parts/${partId}/lots`) as Promise<StockLot[]>,
  );
  useEffect(() => {
    let cancelled = false;
    loadLots(part.id).then(
      (lots) => {
        if (!cancelled) setLoaded({ partId: part.id, lots });
      },
      () => {
        if (!cancelled) setLoaded({ partId: part.id, lots: [] });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [part.id]);

  const lots = loaded?.partId === part.id ? loaded.lots : [];
  const here = locationId
    ? lotsAt(lots, locationId).filter((item) => item.quantity > 0)
    : lots.filter((lot) => lot.quantity > 0).map((lot) => ({ lot, quantity: lot.quantity }));

  // Not where the material is taken from: shown so the number can be
  // checked or the stock moved first, never taken from here.
  const elsewhere = locationId
    ? lots.flatMap((lot) =>
        lot.balances
          .filter((balance) => balance.location_id !== locationId && balance.quantity > 0)
          .map((balance) => `${lot.number} (${balance.location_code})`),
      )
    : [];
  const typedNumbers = parseNumbers(typed);
  const serials = [...picked, ...typedNumbers];
  const twice = kind === "serial" ? duplicateNumber(serials) : null;
  const batch = kind === "batch" ? (typedNumbers[0] ?? picked[0] ?? "") : "";
  const ready = kind === "serial" ? serials.length > 0 && !twice : batch !== "";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    if (kind === "serial") {
      onTake(serials.map((number) => ({ number, quantity: 1 })), serials.length);
    } else {
      onTake([{ number: batch, quantity }], quantity);
    }
  }

  function toggle(number: string) {
    if (kind === "batch") {
      setPicked(picked[0] === number ? [] : [number]);
      setTyped("");
      return;
    }
    setPicked(picked.includes(number) ? picked.filter((item) => item !== number) : [...picked, number]);
  }

  return (
    <form className="part-amount lot-prompt" onSubmit={submit}>
      <strong>
        {kind === "serial" ? `Vilket serienummer har ${part.name}?` : `Vilken batch av ${part.name}?`}
      </strong>
      {kind === "batch" && (
        <p className="job-note">
          Ingen batch inom bäst före-datum finns där materialet tas. Välj batchen du tar eller skriv numret från
          förpackningen ({formatQuantity(quantity, part.unit)}).
        </p>
      )}
      {loaded === null ? (
        <p className="job-note">Hämtar...</p>
      ) : (
        here.length > 0 && (
          <div className="lot-choices">
            {here.map(({ lot, quantity: available }) => {
              const expired = expiryState(lot.best_before, today) === "expired";
              return (
                <button
                  type="button"
                  key={lot.id}
                  className={`lot-choice ${picked.includes(lot.number) ? "picked" : ""} ${expired ? "expired" : ""}`}
                  aria-pressed={picked.includes(lot.number)}
                  onClick={() => toggle(lot.number)}
                  disabled={busy}
                >
                  <strong>{lot.number}</strong>
                  <small>
                    {kind === "batch" ? formatQuantity(available, part.unit) : ""}
                    {lot.best_before ? ` ${bestBeforeText(lot.best_before, today)}` : ""}
                  </small>
                </button>
              );
            })}
          </div>
        )
      )}
      {loaded !== null && here.length === 0 && (
        <p className="job-note">Inga {kind === "serial" ? "serienummer" : "batcher"} registrerade där du tar materialet.</p>
      )}
      {elsewhere.length > 0 && (
        <p className="job-note">
          På andra platser: {elsewhere.slice(0, 6).join(", ")}
          {elsewhere.length > 6 ? ` och ${elsewhere.length - 6} till` : ""}.
        </p>
      )}
      <label>
        {kind === "serial" ? "Annat serienummer (skanna eller skriv)" : "Batchnummer"}
        <input
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            if (kind === "batch") setPicked([]);
          }}
          autoComplete="off"
          maxLength={kind === "batch" ? 100 : undefined}
          disabled={busy}
        />
      </label>
      {twice && <p className="job-note warn">Serienumret {twice} finns två gånger.</p>}
      <div className="part-amount-row">
        <button type="submit" className="button primary" disabled={busy || !ready}>
          {kind === "serial" && serials.length > 1 ? `Lägg till ${serials.length}` : "Lägg till"}
        </button>
        <button type="button" className="button ghost" onClick={onCancel} disabled={busy}>
          Avbryt
        </button>
      </div>
    </form>
  );
}

export default LotPrompt;
