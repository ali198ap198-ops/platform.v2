import { useMemo, useState, type FormEvent } from "react";
import LotSearchResults from "./LotSearchResults";
import LotTracePanel from "./LotTracePanel";
import { Link, useSearchParams } from "react-router";
import { PATHS } from "../app/navigation";
import type { Part, PartCreate, StockLocation, StockLot, WorkshopUser } from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { buildPartSearchIndex, searchParts } from "./partSearch";
import LabelsButton from "./LabelsButton";
import { formatDateTime } from "../shared/utils";
import PartNumbersPanel, { type PartNumberActions } from "./PartNumbersPanel";
import PartCardPanel, { type PartCardActions } from "./PartCardPanel";
import { COMMON_UNITS, EMPTY_DRAFT, draftProblems, partCreate, type PartDraft } from "./partForm";
import { formatQuantity, quantityProblem } from "../shared/quantities";
import { formatMoney } from "../shared/jobLogic";
import LocationSelect from "./LocationSelect";
import type { LoadMovements } from "./StockHistory";
import { defaultLocation, locationLabel } from "../shared/locations";
import { TRACKING_LABELS, bestBeforeText, expiryState, todayIso } from "../shared/lots";
import type { Tracking } from "../shared/types";

// Rendering tens of thousands of table rows would be slow; only the first
// matches are shown and the user is asked to narrow the search.
const MAX_ROWS = 200;

type PartsTabProps = {
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  loadMovements: LoadMovements;
  currentUser: WorkshopUser;
  canManage: boolean;
  onCreate: (data: PartCreate) => Promise<void>;
  numberActions: PartNumberActions;
  cardActions: PartCardActions;
};

// One panel at a time opens above the table: the part card or the number
// history.
type OpenPanel = { partId: string; kind: "card" | "numbers" } | null;

function PartsTab({
  parts,
  partsById,
  locations,
  locationsById,
  loadMovements,
  currentUser,
  canManage,
  onCreate,
  numberActions,
  cardActions,
}: PartsTabProps) {
  const [query, setQuery] = useState("");
  // The open panel's part is looked up in `parts`, so it always shows the
  // latest numbers, barcodes and prices.
  // /lager/artiklar?artikel=<id> (a link from the assistant) opens the card.
  const linkedPart = useSearchParams()[0].get("artikel");
  const [open, setOpen] = useState<OpenPanel>(linkedPart ? { partId: linkedPart, kind: "card" } : null);
  // A later link (e.g. from Inköp) opens that card too.
  const [seenLink, setSeenLink] = useState(linkedPart);
  if (linkedPart !== seenLink) {
    setSeenLink(linkedPart);
    if (linkedPart) setOpen({ partId: linkedPart, kind: "card" });
  }
  const [articleNumber, setArticleNumber] = useState("");
  const [draft, setDraft] = useState<PartDraft>(EMPTY_DRAFT);
  const [initialStock, setInitialStock] = useState("0");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  // The list is what is used every day; creating a part is rare, so the
  // form opens from a button instead of standing above the list.
  const [creating, setCreating] = useState(false);
  // A batch or serial number found by the search, being traced.
  const [tracing, setTracing] = useState<StockLot | null>(null);

  const unitInfo = { unit: draft.unit.trim() || "st", whole_units: !draft.decimals };
  const tracked = draft.tracking !== "none";
  const request = partCreate(draft, articleNumber, tracked ? "0" : initialStock);
  const problems = [
    ...(draft.name || articleNumber ? draftProblems(draft) : []),
    tracked ? "" : quantityProblem(initialStock, unitInfo, true),
  ].filter(Boolean);
  const today = todayIso();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await onCreate(request);
      const place = request.default_location_id
        ? locationsById.get(request.default_location_id)
        : defaultLocation(locations);
      setSuccess(
        request.tracking !== "none"
          ? `Artikel ${request.article_number} skapades. Saldot läggs in med en inleverans som anger ` +
              (request.tracking === "serial" ? "serienumren." : "batchnumret.")
          : `Artikel ${request.article_number} skapades med saldo ${formatQuantity(request.initial_stock, request.unit)}` +
              (place ? ` på ${locationLabel(place)}.` : "."),
      );
      setArticleNumber("");
      setDraft(EMPTY_DRAFT);
      setInitialStock("0");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skapa artikeln."));
    } finally {
      setSaving(false);
    }
  }

  // Keys are prepared once per parts list; typing in the search (or in the
  // create form) does not re-normalize all parts.
  const index = useMemo(() => buildPartSearchIndex(parts), [parts]);
  const { needle, matches, total, historical, historicalTotal } = useMemo(
    () => searchParts(index, query, MAX_ROWS),
    [index, query]
  );
  const openPart = open ? parts.find((part) => part.id === open.partId) ?? null : null;
  const numbersLabel = canManage ? "Nummer" : "Nummerhistorik";

  function toggle(partId: string, kind: "card" | "numbers") {
    setOpen(open?.partId === partId && open.kind === kind ? null : { partId, kind });
  }

  return (
    <>
      {canManage && creating && (
        <form className="panel-card" onSubmit={handleSubmit}>
          <div className="workshop-list-heading">
            <h2>Ny artikel</h2>
            <button type="button" className="link-button" onClick={() => setCreating(false)}>
              Stäng
            </button>
          </div>

          <div className="panel-form-grid">
            <label>
              Artikelnummer
              <input
                className="panel-select"
                value={articleNumber}
                onChange={(event) => setArticleNumber(event.target.value)}
                maxLength={100}
                required
              />
            </label>

            <label>
              Namn
              <input
                className="panel-select"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                maxLength={255}
                required
              />
            </label>

            <label>
              Beskrivning (valfri)
              <input
                className="panel-select"
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </label>

            <label>
              Enhet
              <input
                className="panel-select"
                value={draft.unit}
                maxLength={10}
                list="new-part-units"
                onChange={(event) => setDraft({ ...draft, unit: event.target.value })}
              />
            </label>

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={draft.decimals}
                onChange={(event) => setDraft({ ...draft, decimals: event.target.checked })}
              />
              Säljs i delar av enheten (t.ex. 2,5 l)
            </label>

            <label>
              Plats (där artikeln förvaras)
              <LocationSelect
                locations={locations}
                value={draft.locationId}
                emptyLabel={`Standardplatsen${defaultLocation(locations) ? ` (${locationLabel(defaultLocation(locations)!)})` : ""}`}
                onChange={(locationId) => setDraft({ ...draft, locationId })}
              />
            </label>

            <label>
              Spårning
              <select
                className="panel-select"
                value={draft.tracking}
                onChange={(event) => {
                  const tracking = event.target.value as Tracking;
                  setDraft({ ...draft, tracking, bestBefore: tracking === "none" ? false : draft.bestBefore });
                }}
              >
                {(Object.keys(TRACKING_LABELS) as Tracking[]).map((tracking) => (
                  <option key={tracking} value={tracking}>
                    {TRACKING_LABELS[tracking]}
                  </option>
                ))}
              </select>
            </label>

            {tracked && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={draft.bestBefore}
                  onChange={(event) => setDraft({ ...draft, bestBefore: event.target.checked })}
                />
                Bäst före-datum krävs vid inleverans
              </label>
            )}

            {tracked ? (
              <p className="part-picker-hint">
                Startsaldo anges inte: saldot läggs in med en inleverans som anger{" "}
                {draft.tracking === "serial" ? "serienumren" : "batchnumret"}.
              </p>
            ) : (
              <label>
                Startsaldo ({unitInfo.unit})
                <input
                  className="panel-select"
                  inputMode="decimal"
                  value={initialStock}
                  onChange={(event) => setInitialStock(event.target.value)}
                />
              </label>
            )}

            <label>
              Försäljningspris (kr, exkl. moms)
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.unitPrice}
                onChange={(event) => setDraft({ ...draft, unitPrice: event.target.value })}
              />
            </label>

            <label>
              Inköpspris (valfritt)
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.purchasePrice}
                onChange={(event) => setDraft({ ...draft, purchasePrice: event.target.value })}
              />
            </label>

            <label>
              Miniminivå (valfri)
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.minLevel}
                onChange={(event) => setDraft({ ...draft, minLevel: event.target.value })}
              />
            </label>
          </div>
          <datalist id="new-part-units">
            {COMMON_UNITS.map((unit) => (
              <option key={unit} value={unit} />
            ))}
          </datalist>

          {problems.length > 0 && (
            <div className="workshop-warning workshop-form-message">{problems.join(" ")}</div>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {success && <div className="workshop-success workshop-form-message">{success}</div>}

          <button
            className="panel-primary-button"
            type="submit"
            disabled={saving || !request}
          >
            {saving ? "Skapar..." : "Skapa artikel"}
          </button>
        </form>
      )}

      <div className="list-section">
        <div className="workshop-list-heading">
          <h2>Artiklar och lagersaldo</h2>
          <input
            type="search"
            className="panel-select workshop-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Sök artikel, alias, batch- eller serienummer"
            aria-label="Sök artiklar"
          />
          {canManage && !creating && (
            <button type="button" className="panel-primary-button" onClick={() => setCreating(true)}>
              Ny artikel
            </button>
          )}
          {canManage && !creating && (
            <Link className="button" to={`${PATHS.setup}?lista=parts`}>
              Läs in från fil
            </Link>
          )}
        </div>

        {matches.length > 0 && (
          <div className="download-row">
            <LabelsButton kind="parts" ids={matches.map((match) => match.part.id)}>
              Etiketter för de {matches.length} som visas
            </LabelsButton>
          </div>
        )}
        <LotSearchResults query={query} onTrace={setTracing} />
        {tracing && (
          <LotTracePanel
            key={tracing.id}
            lotId={tracing.id}
            unit={partsById.get(tracing.part_id)?.unit ?? "st"}
            currentUser={currentUser}
            onClose={() => setTracing(null)}
          />
        )}

        {openPart && open?.kind === "numbers" && (
          <PartNumbersPanel
            key={openPart.id}
            part={openPart}
            currentUser={currentUser}
            canManage={canManage}
            actions={numberActions}
            onClose={() => setOpen(null)}
          />
        )}
        {openPart && open?.kind === "card" && (
          <PartCardPanel
            key={openPart.id}
            part={openPart}
            partsById={partsById}
            locations={locations}
            locationsById={locationsById}
            loadMovements={loadMovements}
            currentUser={currentUser}
            canManage={canManage}
            actions={cardActions}
            onClose={() => setOpen(null)}
          />
        )}

        <p className="part-picker-hint">
          {needle
            ? `${total} av ${parts.length} artiklar matchar.`
            : `${parts.length} artiklar.`}
          {total > matches.length &&
            ` Visar de första ${matches.length} – förfina sökningen för att se fler.`}
        </p>

        {historical.length > 0 && (
          <div className="part-picker-historical" role="note">
            <p className="part-picker-historical-heading">
              Historiska nummer som matchar sökningen
            </p>
            {historical.map((match) => (
              <div key={match.part.id} className="part-picker-historical-item">
                <span>
                  <s>{match.number}</s> pensionerades{" "}
                  {formatDateTime(match.retiredAt)}. Nuvarande nummer:{" "}
                  <strong>{match.part.article_number}</strong> {match.part.name}
                </span>
                <span className="row-actions">
                  <button
                    type="button"
                    onClick={() => setOpen({ partId: match.part.id, kind: "numbers" })}
                  >
                    Visa historik
                  </button>
                </span>
              </div>
            ))}
            {historicalTotal > historical.length && (
              <p className="part-picker-hint">
                Visar {historical.length} av {historicalTotal} historiska träffar.
              </p>
            )}
          </div>
        )}

        {parts.length === 0 ? (
          <p>Inga artiklar har registrerats ännu.</p>
        ) : matches.length === 0 ? (
          historical.length === 0 && <p>Ingen artikel matchar sökningen.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Artikelnummer</th>
                  <th>Namn</th>
                  <th>Plats</th>
                  <th>Lagersaldo</th>
                  <th>Pris</th>
                  <th aria-label="Åtgärder" />
                </tr>
              </thead>
              <tbody>
                {matches.map(({ part, via, alias }) => (
                  <tr
                    key={part.id}
                    className={part.id === open?.partId ? "workshop-selected-row" : ""}
                  >
                    <td className="part-number-cell">
                      <strong>{part.article_number}</strong>
                      {via === "alias" && (
                        <span className="part-picker-alias">Träff på alias {alias}</span>
                      )}
                      {via === "barcode" && (
                        <span className="part-picker-alias">Träff på streckkod {alias}</span>
                      )}
                      {(part.aliases ?? []).length > 0 && (
                        <span className="part-number-aliases">
                          {(part.aliases ?? []).map((item) => (
                            <span className="part-number-badge alias" key={item}>
                              Alias: {item}
                            </span>
                          ))}
                        </span>
                      )}
                      {(part.retired_numbers ?? []).map((item) => (
                        <span className="part-number-retired-item" key={item.number}>
                          Tidigare: <s>{item.number}</s>{" "}
                          <span>t.o.m. {formatDateTime(item.retired_at)}</span>
                        </span>
                      ))}
                    </td>
                    <td>
                      {part.name}
                      {part.description && <small className="part-row-description">{part.description}</small>}
                    </td>
                    <td>
                      {part.location ?? "–"}
                      {part.stock_balances.filter((balance) => balance.location_code !== part.location).length >
                        0 && (
                        <small className="part-row-description">
                          Även:{" "}
                          {part.stock_balances
                            .filter((balance) => balance.location_code !== part.location)
                            .map((balance) => balance.location_code)
                            .join(", ")}
                        </small>
                      )}
                    </td>
                    <td>
                      <span
                        className={`stock-pill ${part.stock_quantity <= 0 ? "empty" : ""}`}
                      >
                        {formatQuantity(part.stock_quantity, part.unit)}
                      </span>
                      {part.below_minimum && (
                        <span className="part-number-badge warn">
                          Under min ({formatQuantity(part.min_level ?? 0, part.unit)})
                        </span>
                      )}
                      {part.needs_count && <span className="part-number-badge warn">Behöver räknas</span>}
                      {(part.tracking ?? "none") !== "none" && (
                        <span className="part-number-badge">{TRACKING_LABELS[part.tracking ?? "none"]}</span>
                      )}
                      {part.earliest_best_before &&
                        expiryState(part.earliest_best_before, today) !== "ok" && (
                          <span
                            className={`part-number-badge ${
                              expiryState(part.earliest_best_before, today) === "expired" ? "danger" : "warn"
                            }`}
                          >
                            {expiryState(part.earliest_best_before, today) === "expired"
                              ? `Utgången batch (${part.earliest_best_before})`
                              : `Snart ${bestBeforeText(part.earliest_best_before, today)}`}
                          </span>
                        )}
                    </td>
                    <td>
                      {formatMoney(part.unit_price)}/{part.unit}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          onClick={() => toggle(part.id, "card")}
                          aria-expanded={open?.partId === part.id && open.kind === "card"}
                        >
                          {open?.partId === part.id && open.kind === "card" ? "Stäng" : "Artikelkort"}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggle(part.id, "numbers")}
                          aria-expanded={open?.partId === part.id && open.kind === "numbers"}
                        >
                          {open?.partId === part.id && open.kind === "numbers" ? "Stäng" : numbersLabel}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export default PartsTab;
