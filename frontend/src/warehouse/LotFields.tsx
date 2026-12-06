import type { Part, StockLot } from "../shared/types";
import {
  bestBeforeText,
  expiryState,
  fefoPick,
  findLot,
  formatLots,
  lotsAt,
  parseNumbers,
  trackingOf,
  type LotDraft,
  type LotMode,
} from "../shared/lots";
import { formatQuantity } from "../shared/quantities";

type Props = {
  part: Part;
  mode: LotMode;
  // The part's lots (usePartLots).
  lots: StockLot[];
  // Where the stock is taken from or counted.
  locationId: string;
  draft: LotDraft;
  onChange: (draft: LotDraft) => void;
  // The form's quantity, for the first-expired-first-out preview.
  quantity: number | null;
  today: string;
  disabled?: boolean;
};

function lotOption(lot: StockLot, quantity: number, unit: string, today: string): string {
  const date = bestBeforeText(lot.best_before, today);
  return `${lot.number} · ${formatQuantity(quantity, unit)}${date ? ` · ${date}` : ""}`;
}

/**
 * The batch or serial number fields of a stock form: what is received,
 * taken, moved or counted. Nothing for a part without lots. The request is
 * built from the draft by lotRequest (lots.ts).
 */
function LotFields({ part, mode, lots, locationId, draft, onChange, quantity, today, disabled }: Props) {
  const tracking = trackingOf(part);
  if (tracking === "none") return null;

  const here = lotsAt(lots, locationId);
  const listId = `lot-numbers-${part.id}`;
  const set = (change: Partial<LotDraft>) => onChange({ ...draft, ...change });
  const datalist = (
    <datalist id={listId}>
      {lots.map((lot) => (
        <option key={lot.id} value={lot.number} />
      ))}
    </datalist>
  );

  if (mode === "receive" && tracking === "serial") {
    const count = parseNumbers(draft.serialText).length;
    return (
      <div className="lot-fields">
        <label>
          Serienummer (ett per rad)
          <textarea
            className="user-role-select lot-serials"
            rows={3}
            value={draft.serialText}
            onChange={(event) => set({ serialText: event.target.value })}
            placeholder="Skanna eller skriv, ett per rad"
            disabled={disabled}
          />
        </label>
        {part.tracks_best_before && (
          <label>
            Bäst före
            <input
              type="date"
              className="user-role-select"
              value={draft.bestBefore}
              onChange={(event) => set({ bestBefore: event.target.value })}
              disabled={disabled}
            />
          </label>
        )}
        <p className="part-picker-hint">
          {count === 0 ? "Antalet följer antalet serienummer." : `${count} serienummer = ${formatQuantity(count, part.unit)}.`}
        </p>
      </div>
    );
  }

  if (mode === "receive") {
    const known = draft.number.trim() ? findLot(lots, draft.number) : undefined;
    return (
      <div className="lot-fields">
        <label>
          Batchnummer
          <input
            className="user-role-select"
            value={draft.number}
            list={listId}
            maxLength={100}
            onChange={(event) => set({ number: event.target.value })}
            placeholder="Som på förpackningen"
            disabled={disabled}
          />
        </label>
        {known?.best_before ? (
          <p className="part-picker-hint">
            Känd batch, {bestBeforeText(known.best_before, today)}.
          </p>
        ) : (
          (part.tracks_best_before || draft.bestBefore) && (
            <label>
              Bäst före{part.tracks_best_before ? "" : " (valfritt)"}
              <input
                type="date"
                className="user-role-select"
                value={draft.bestBefore}
                onChange={(event) => set({ bestBefore: event.target.value })}
                disabled={disabled}
              />
            </label>
          )
        )}
        {datalist}
      </div>
    );
  }

  if (mode === "take" && tracking === "serial") {
    const inStock = here.filter((item) => item.quantity > 0);
    const typed = parseNumbers(draft.serialText).length;
    const total = draft.serials.length + typed;
    return (
      <div className="lot-fields">
        <fieldset className="lot-serial-list" disabled={disabled}>
          <legend>Serienummer</legend>
          {inStock.length === 0 && <p className="part-picker-hint">Inga serienummer finns registrerade här.</p>}
          {inStock.map(({ lot }) => (
            <label key={lot.id} className="checkbox-label">
              <input
                type="checkbox"
                checked={draft.serials.includes(lot.number)}
                onChange={(event) =>
                  set({
                    serials: event.target.checked
                      ? [...draft.serials, lot.number]
                      : draft.serials.filter((number) => number !== lot.number),
                  })
                }
              />
              {lot.number}
              {lot.best_before && <small> · {bestBeforeText(lot.best_before, today)}</small>}
            </label>
          ))}
        </fieldset>
        <label>
          Annat serienummer (valfritt, ett per rad)
          <textarea
            className="user-role-select lot-serials"
            rows={2}
            value={draft.serialText}
            onChange={(event) => set({ serialText: event.target.value })}
            disabled={disabled}
          />
        </label>
        <p className="part-picker-hint">
          {total === 0 ? "Välj eller skriv serienumren som tas." : `${total} serienummer = ${formatQuantity(total, part.unit)}.`}
        </p>
      </div>
    );
  }

  if (mode === "take") {
    const preview = draft.choice === "" && quantity !== null ? fefoPick(here, quantity, today) : null;
    return (
      <div className="lot-fields">
        <label>
          Batch
          <select
            className="user-role-select"
            value={draft.choice}
            onChange={(event) => set({ choice: event.target.value })}
            disabled={disabled}
          >
            <option value="">Först utgående (automatiskt)</option>
            {here
              .filter((item) => item.quantity > 0)
              .map(({ lot, quantity: available }) => (
                <option key={lot.id} value={lot.id}>
                  {lotOption(lot, available, part.unit, today)}
                </option>
              ))}
            <option value="other">Annat batchnummer…</option>
          </select>
        </label>
        {draft.choice === "other" && (
          <label>
            Batchnummer
            <input
              className="user-role-select"
              value={draft.number}
              list={listId}
              maxLength={100}
              onChange={(event) => set({ number: event.target.value })}
              disabled={disabled}
            />
          </label>
        )}
        {draft.choice === "" && quantity !== null && (
          <p className={preview ? "part-picker-hint" : "workshop-warning workshop-form-message"}>
            {preview
              ? `Tas från: ${formatLots(preview)}.`
              : "Ingen batch inom bäst före-datum finns här. Välj en batch eller skriv batchnumret."}
          </p>
        )}
        {draft.choice !== "" && draft.choice !== "other" &&
          expiryState(lots.find((lot) => lot.id === draft.choice)?.best_before, today) === "expired" && (
            <p className="workshop-warning workshop-form-message">Batchen är utgången.</p>
          )}
        {datalist}
      </div>
    );
  }

  // A count: one batch or serial number at the location.
  const label = tracking === "serial" ? "Serienummer" : "Batch";
  const chosenOther = draft.choice === "other";
  const known = chosenOther && draft.number.trim() ? findLot(lots, draft.number) : undefined;
  return (
    <div className="lot-fields">
      <label>
        {label}
        <select
          className="user-role-select"
          value={draft.choice}
          onChange={(event) => set({ choice: event.target.value })}
          disabled={disabled}
        >
          <option value="">Välj {label.toLowerCase()}</option>
          {here.map(({ lot, quantity: recorded }) => (
            <option key={lot.id} value={lot.id}>
              {lotOption(lot, recorded, part.unit, today)}
            </option>
          ))}
          <option value="other">{tracking === "serial" ? "Annat serienummer…" : "Annan batch…"}</option>
        </select>
      </label>
      {chosenOther && (
        <label>
          {tracking === "serial" ? "Serienummer" : "Batchnummer"}
          <input
            className="user-role-select"
            value={draft.number}
            list={listId}
            maxLength={100}
            onChange={(event) => set({ number: event.target.value })}
            disabled={disabled}
          />
        </label>
      )}
      {chosenOther && part.tracks_best_before && !known?.best_before && (
        <label>
          Bäst före
          <input
            type="date"
            className="user-role-select"
            value={draft.bestBefore}
            onChange={(event) => set({ bestBefore: event.target.value })}
            disabled={disabled}
          />
        </label>
      )}
      {datalist}
    </div>
  );
}

export default LotFields;
