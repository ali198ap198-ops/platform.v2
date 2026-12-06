import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  Part,
  PartAliasCreate,
  PartNumber,
  PrimaryNumberChange,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { normalizeArticleNumber } from "./partSearch";
import { userLabel } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import DateTimeCell from "../shared/DateTimeCell";

export type PartNumberActions = {
  load: (partId: string) => Promise<PartNumber[]>;
  addAlias: (partId: string, data: PartAliasCreate) => Promise<void>;
  retireAlias: (partId: string, numberId: string) => Promise<void>;
  changePrimary: (partId: string, data: PrimaryNumberChange) => Promise<void>;
};

type PartNumbersPanelProps = {
  part: Part;
  currentUser: WorkshopUser;
  canManage: boolean;
  actions: PartNumberActions;
  onClose: () => void;
};

type PendingAction =
  | { type: "retire"; number: PartNumber }
  | { type: "primary"; change: PrimaryNumberChange; caseOnly: boolean };

const KIND_LABELS = { primary: "Primärt", alias: "Alias" } as const;

// Number history of one part. Everyone who can see workshop data can read
// it; only customer admins (canManage) get the forms. The backend enforces
// the same permissions.
function PartNumbersPanel({
  part,
  currentUser,
  canManage,
  actions,
  onClose,
}: PartNumbersPanelProps) {
  // The history is (re)loaded when the part's number information changes:
  // after this panel's own changes and after the page's "Uppdatera" (both
  // reload the parts list), but not when an unrelated refresh leaves the
  // numbers unchanged. retryKey adds explicit reloads ("Försök igen", and
  // after a failed change).
  const aliases = part.aliases ?? [];
  const numbersVersion = JSON.stringify([
    part.article_number,
    aliases,
    (part.retired_numbers ?? []).map((item) => [item.number, item.retired_at]),
  ]);
  const userDirectory = useUserDirectory();
  const [retryKey, setRetryKey] = useState(0);
  const loadKey = `${numbersVersion}#${retryKey}`;

  // Loading is derived by comparing the wanted key with the key of the last
  // finished load, so the effect never sets state synchronously. Responses
  // of superseded loads are ignored (the cancelled flag below). The panel is
  // keyed by part id, so rows from another part are never shown.
  const [loaded, setLoaded] = useState<{
    key: string;
    rows: PartNumber[] | null;
    error: string;
  }>({ key: "", rows: null, error: "" });
  const loading = loaded.key !== loadKey;
  const history = loaded.rows;
  const loadError = loading ? "" : loaded.error;

  const [aliasNumber, setAliasNumber] = useState("");
  const [aliasNote, setAliasNote] = useState("");
  const [primaryNumber, setPrimaryNumber] = useState("");
  const [keepOldAsAlias, setKeepOldAsAlias] = useState(true);
  const [primaryNote, setPrimaryNote] = useState("");

  const [pending, setPending] = useState<PendingAction | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // actions is a new object on every render; loading must only depend on
  // the part's numbers and explicit reloads.
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  });

  // The panel opens above the parts table; bring it into view when it is
  // opened from a row further down.
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  // The confirmation is shown at the top of the panel, possibly far from
  // the button that asked for it (e.g. "Pensionera" in a long history):
  // bring it into view and move focus to it.
  const confirmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending) return;
    confirmRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    confirmRef.current?.focus({ preventScroll: true });
  }, [pending]);

  useEffect(() => {
    let cancelled = false;

    actionsRef.current
      .load(part.id)
      .then((rows) => {
        if (!cancelled) setLoaded({ key: loadKey, rows, error: "" });
      })
      .catch((err) => {
        if (!cancelled) {
          // Keep the last rows visible next to the error.
          setLoaded((previous) => ({
            key: loadKey,
            rows: previous.rows,
            error: workshopErrorMessage(err, "Kunde inte hämta nummerhistoriken."),
          }));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [part.id, loadKey]);

  const activeAliases = (history ?? []).filter(
    (row) => row.kind === "alias" && row.retired_at === null
  );

  // Runs a change. The parent reloads the parts list afterwards (also on
  // failure); a successful change always alters the part's numbers, which
  // reloads the history once via numbersVersion. After a failure the
  // history is reloaded explicitly, since a concurrent change (e.g. a note
  // or a re-added alias) need not be visible in the parts list.
  async function run(change: () => Promise<void>, successMessage: string) {
    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await change();
      setSuccess(successMessage);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Ändringen kunde inte sparas."));
      setRetryKey((key) => key + 1);
      return false;
    } finally {
      setSaving(false);
      setPending(null);
    }
  }

  async function handleAddAlias(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const number = aliasNumber.trim();
    if (!number) return;

    const saved = await run(
      () =>
        actions.addAlias(part.id, {
          number,
          note: aliasNote.trim() || null,
        }),
      `Aliaset ${number} lades till. Artikeln kan nu hittas på numret.`
    );
    if (saved) {
      setAliasNumber("");
      setAliasNote("");
    }
  }

  function handlePrimarySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const number = primaryNumber.trim();
    if (!number) return;

    setError("");
    setSuccess("");
    setPending({
      type: "primary",
      // Same comparison key as the backend: a case-only change creates no
      // alias, whatever the checkbox says.
      caseOnly:
        normalizeArticleNumber(number) ===
        normalizeArticleNumber(part.article_number),
      change: {
        number,
        keep_old_as_alias: keepOldAsAlias,
        note: primaryNote.trim() || null,
      },
    });
  }

  async function confirmPending() {
    if (!pending) return;

    if (pending.type === "retire") {
      const { number } = pending;
      await run(
        () => actions.retireAlias(part.id, number.id),
        `Aliaset ${number.number} pensionerades. Det visas nu som historiskt nummer.`
      );
      return;
    }

    const { change, caseOnly } = pending;
    const previous = part.article_number;
    const saved = await run(
      () => actions.changePrimary(part.id, change),
      caseOnly
        ? `Stavningen ändrades från ${previous} till ${change.number}.`
        : change.keep_old_as_alias
          ? `Primärnumret är nu ${change.number}. ${previous} behölls som alias.`
          : `Primärnumret är nu ${change.number}. ${previous} är pensionerat.`
    );
    if (saved) {
      setPrimaryNumber("");
      setPrimaryNote("");
      setKeepOldAsAlias(true);
    }
  }

  const primaryCaseOnly =
    primaryNumber.trim() !== "" &&
    normalizeArticleNumber(primaryNumber) ===
      normalizeArticleNumber(part.article_number);

  return (
    <section
      ref={sectionRef}
      className="part-number-panel"
      aria-label={`Artikelnummer för ${part.article_number}`}>
      <div className="workshop-list-heading">
        <h2>
          Artikelnummer – {part.article_number} {part.name}
        </h2>
        <button type="button" className="refresh-documents" onClick={onClose}>
          Stäng
        </button>
      </div>

      <div className="part-number-summary">
        <span className="part-number-badge primary">
          Primärt: {part.article_number}
        </span>
        {aliases.map((alias) => (
          <span className="part-number-badge alias" key={alias}>
            Alias: {alias}
          </span>
        ))}
        {aliases.length === 0 && (
          <span className="part-picker-hint">Inga aktiva alias.</span>
        )}
      </div>

      {error && <div className="document-error workshop-form-message">{error}</div>}
      {success && <div className="workshop-success workshop-form-message">{success}</div>}

      {pending && (
        <div
          ref={confirmRef}
          className="workshop-warning part-number-confirm"
          role="alertdialog"
          aria-label="Bekräfta ändring av artikelnummer"
          tabIndex={-1}
        >
          <p>
            {pending.type === "retire"
              ? `Pensionera aliaset ${pending.number.number}? Numret blir historiskt, kan inte längre väljas för uttag och kan därefter användas av en annan artikel.`
              : pending.caseOnly
                ? `Ändra stavningen från ${part.article_number} till ${pending.change.number}? Det är samma nummer, så inget alias skapas.`
                : pending.change.keep_old_as_alias
                  ? `Byt primärnummer från ${part.article_number} till ${pending.change.number}? ${part.article_number} behålls som aktivt alias.`
                  : `Byt primärnummer från ${part.article_number} till ${pending.change.number}? ${part.article_number} pensioneras och kan därefter användas av en annan artikel.`}
          </p>
          <div className="user-row-actions">
            <button
              type="button"
              className="user-enable-button"
              onClick={() => void confirmPending()}
              disabled={saving}
            >
              {saving ? "Sparar..." : "Bekräfta"}
            </button>
            <button type="button" onClick={() => setPending(null)} disabled={saving}>
              Avbryt
            </button>
          </div>
        </div>
      )}

      {canManage && (
        <div className="part-number-forms">
          <form className="user-create-card" onSubmit={handleAddAlias}>
            <h2>Lägg till alias</h2>
            <div className="user-form-grid">
              <label>
                Aliasnummer
                <input
                  className="user-role-select"
                  value={aliasNumber}
                  onChange={(event) => setAliasNumber(event.target.value)}
                  maxLength={100}
                  required
                  disabled={saving}
                />
              </label>
              <label>
                Kommentar (valfri)
                <input
                  className="user-role-select"
                  value={aliasNote}
                  onChange={(event) => setAliasNote(event.target.value)}
                  disabled={saving}
                />
              </label>
            </div>
            <button
              className="user-primary-button"
              type="submit"
              disabled={saving || pending !== null || !aliasNumber.trim()}
            >
              Lägg till alias
            </button>
          </form>

          <form className="user-create-card" onSubmit={handlePrimarySubmit}>
            <h2>Byt primärnummer</h2>
            <div className="user-form-grid">
              <label>
                Nytt primärnummer
                <input
                  className="user-role-select"
                  value={primaryNumber}
                  onChange={(event) => setPrimaryNumber(event.target.value)}
                  maxLength={100}
                  required
                  disabled={saving}
                />
              </label>
              <label>
                Kommentar (valfri)
                <input
                  className="user-role-select"
                  value={primaryNote}
                  onChange={(event) => setPrimaryNote(event.target.value)}
                  disabled={saving}
                />
              </label>
            </div>
            <label className="workshop-checkbox">
              <input
                type="checkbox"
                checked={keepOldAsAlias && !primaryCaseOnly}
                onChange={(event) => setKeepOldAsAlias(event.target.checked)}
                disabled={saving || primaryCaseOnly}
              />
              Behåll {part.article_number} som aktivt alias
            </label>
            {primaryCaseOnly && (
              <p className="part-picker-hint">
                Endast stavningen (versaler/gemener) ändras. Det är samma nummer,
                så inget alias skapas.
              </p>
            )}
            <button
              className="user-primary-button"
              type="submit"
              disabled={saving || pending !== null || !primaryNumber.trim()}
            >
              Byt primärnummer
            </button>
          </form>
        </div>
      )}

      <h3 className="part-number-history-heading">
        Historik{loading && history !== null ? " (uppdateras...)" : ""}
      </h3>
      {loadError && (
        <div className="document-error">
          {loadError}{" "}
          <button
            type="button"
            className="refresh-documents"
            onClick={() => setRetryKey((key) => key + 1)}
          >
            Försök igen
          </button>
        </div>
      )}
      {loading && history === null ? (
        <p>Hämtar nummerhistorik...</p>
      ) : history === null ? null : history.length === 0 ? (
        <p>Ingen nummerhistorik hittades.</p>
      ) : (
        <div className="users-table-wrap">
          <table className="users-table part-number-table">
            <thead>
              <tr>
                <th>Nummer</th>
                <th>Typ</th>
                <th>Status</th>
                <th>Från</th>
                <th>Till</th>
                <th>Ändrad av</th>
                <th>Kommentar</th>
                {canManage && <th aria-label="Åtgärder" />}
              </tr>
            </thead>
            <tbody>
              {history.map((row) => {
                const active = row.retired_at === null;
                return (
                  <tr key={row.id} className={active ? "" : "part-number-retired"}>
                    <td>
                      <strong>{row.number}</strong>
                    </td>
                    <td>{KIND_LABELS[row.kind]}</td>
                    <td>
                      <span className={`part-number-badge ${active ? row.kind : "retired"}`}>
                        {active ? "Aktivt" : "Pensionerat"}
                      </span>
                    </td>
                    <DateTimeCell value={row.created_at} />
                    <DateTimeCell value={row.retired_at} />
                    <td>
                      {active
                        ? row.created_by
                          ? userLabel(row.created_by, currentUser, userDirectory)
                          : "Migrering"
                        : userLabel(row.retired_by, currentUser, userDirectory)}
                    </td>
                    <td>{row.note || "–"}</td>
                    {canManage && (
                      <td>
                        {active && row.kind === "alias" && (
                          <div className="user-row-actions">
                            <button
                              type="button"
                              className="user-disable-button"
                              onClick={() => {
                                setError("");
                                setSuccess("");
                                setPending({ type: "retire", number: row });
                              }}
                              disabled={saving || pending !== null}
                            >
                              Pensionera
                            </button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {activeAliases.length === 0 && history && history.length > 0 && canManage && (
        <p className="part-picker-hint">Artikeln har inga aktiva alias att pensionera.</p>
      )}
    </section>
  );
}

export default PartNumbersPanel;
