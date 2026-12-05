import { useMemo, useState, type FormEvent } from "react";
import type { Part, PartCreate, WorkshopUser } from "./types";
import { workshopErrorMessage } from "./messages";
import { buildPartSearchIndex, searchParts } from "./partSearch";
import { formatDateTime } from "./utils";
import PartNumbersPanel, { type PartNumberActions } from "./PartNumbersPanel";

// Rendering tens of thousands of table rows would be slow; only the first
// matches are shown and the user is asked to narrow the search.
const MAX_ROWS = 200;

type PartsTabProps = {
  parts: Part[];
  currentUser: WorkshopUser;
  canManage: boolean;
  onCreate: (data: PartCreate) => Promise<void>;
  numberActions: PartNumberActions;
};

function PartsTab({
  parts,
  currentUser,
  canManage,
  onCreate,
  numberActions,
}: PartsTabProps) {
  const [query, setQuery] = useState("");
  // The part whose number history is open. Looked up in `parts` so the
  // panel always shows the latest primary number and aliases.
  const [numbersPartId, setNumbersPartId] = useState<string | null>(null);
  const [articleNumber, setArticleNumber] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [initialStock, setInitialStock] = useState("0");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const stockValue = Number(initialStock);
  const stockValid = Number.isInteger(stockValue) && stockValue >= 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!articleNumber.trim() || !name.trim() || !stockValid) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await onCreate({
        article_number: articleNumber.trim(),
        name: name.trim(),
        description: description.trim() || null,
        initial_stock: stockValue,
      });
      setSuccess(`Artikel ${articleNumber.trim()} skapades med saldo ${stockValue}.`);
      setArticleNumber("");
      setName("");
      setDescription("");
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
  const numbersPart = numbersPartId
    ? parts.find((part) => part.id === numbersPartId) ?? null
    : null;
  const numbersLabel = canManage ? "Hantera nummer" : "Visa historik";

  return (
    <>
      {canManage && (
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Ny artikel</h2>

          <div className="user-form-grid">
            <label>
              Artikelnummer
              <input
                className="user-role-select"
                value={articleNumber}
                onChange={(event) => setArticleNumber(event.target.value)}
                maxLength={100}
                required
              />
            </label>

            <label>
              Namn
              <input
                className="user-role-select"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={255}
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

            <label>
              Startsaldo
              <input
                className="user-role-select"
                type="number"
                min={0}
                step={1}
                value={initialStock}
                onChange={(event) => setInitialStock(event.target.value)}
                required
              />
            </label>
          </div>

          {!stockValid && (
            <div className="workshop-warning workshop-form-message">
              Startsaldot måste vara ett heltal som är 0 eller större.
            </div>
          )}
          {error && <div className="document-error workshop-form-message">{error}</div>}
          {success && <div className="workshop-success workshop-form-message">{success}</div>}

          <button
            className="user-primary-button"
            type="submit"
            disabled={saving || !articleNumber.trim() || !name.trim() || !stockValid}
          >
            {saving ? "Skapar..." : "Skapa artikel"}
          </button>
        </form>
      )}

      <div className="users-list-section">
        <div className="workshop-list-heading">
          <h2>Artiklar och lagersaldo</h2>
          <input
            type="search"
            className="user-role-select workshop-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Sök artikelnummer, alias eller namn"
            aria-label="Sök artiklar"
          />
        </div>

        {numbersPart && (
          <PartNumbersPanel
            key={numbersPart.id}
            part={numbersPart}
            currentUser={currentUser}
            canManage={canManage}
            actions={numberActions}
            onClose={() => setNumbersPartId(null)}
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
                <span className="user-row-actions">
                  <button
                    type="button"
                    onClick={() => setNumbersPartId(match.part.id)}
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
          <div className="users-table-wrap">
            <table className="users-table">
              <thead>
                <tr>
                  <th>Artikelnummer</th>
                  <th>Namn</th>
                  <th>Beskrivning</th>
                  <th>Lagersaldo</th>
                  <th aria-label="Åtgärder" />
                </tr>
              </thead>
              <tbody>
                {matches.map(({ part, via, alias }) => (
                  <tr
                    key={part.id}
                    className={part.id === numbersPartId ? "workshop-selected-row" : ""}
                  >
                    <td className="part-number-cell">
                      <strong>{part.article_number}</strong>
                      {via === "alias" && (
                        <span className="part-picker-alias">Träff på alias {alias}</span>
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
                    <td>{part.name}</td>
                    <td>{part.description || "–"}</td>
                    <td>
                      <span
                        className={`stock-pill ${part.stock_quantity === 0 ? "empty" : ""}`}
                      >
                        {part.stock_quantity}
                      </span>
                    </td>
                    <td>
                      <div className="user-row-actions">
                        <button
                          type="button"
                          onClick={() =>
                            setNumbersPartId(
                              part.id === numbersPartId ? null : part.id
                            )
                          }
                          aria-expanded={part.id === numbersPartId}
                        >
                          {part.id === numbersPartId ? "Stäng" : numbersLabel}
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
