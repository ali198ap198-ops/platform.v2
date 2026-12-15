import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  CountReason,
  Part,
  StockCountCreate,
  StockCountDetail,
  StockCountEntryCreate,
  StockCountLine,
  StockCountUnknown,
  StockCountUnknownCreate,
  StockCountUnknownResolve,
  StockLocation,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import { byUserLabel, formatDateTime } from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import { locationLabel } from "../shared/locations";
import {
  COUNT_KIND_LABELS,
  COUNT_STATUS_LABELS,
  approvalBlock,
  approvalConfirmation,
  formatValue,
  pendingEntries,
  pendingFromDrafts,
  progressText,
  withQueuedCounts,
  withSavedLines,
  withoutSaved,
  type CountDrafts,
} from "./stockCounts";
import { useQueuedFor, useReloadWhenDelivered } from "../offline/OfflineContext";
import { queuedCounts, queuedFound } from "../offline/projection";
import { Download } from "lucide-react";
import DownloadButton from "../shared/DownloadButton";
import { REPORT_FORMATS, type ReportFormat } from "../shared/download";
import StockCountCounting from "./StockCountCounting";
import StockCountLines from "./StockCountLines";
import StockCountUnknowns from "./StockCountUnknowns";

// Provided by WorkshopPage; each reloads the list of counts (and the
// parts, when stock changed) after it.
export type StockCountActions = {
  load: (countId: string) => Promise<StockCountDetail>;
  create: (data: StockCountCreate) => Promise<StockCountDetail>;
  /** The saved lines; null when the entries were kept on the phone. */
  addEntries: (countId: string, entries: StockCountEntryCreate[]) => Promise<StockCountLine[] | null>;
  updateLine: (
    countId: string,
    lineId: string,
    data: { reason?: CountReason | null; note?: string | null },
  ) => Promise<StockCountLine>;
  addUnknown: (countId: string, data: StockCountUnknownCreate) => Promise<StockCountUnknown>;
  resolveUnknown: (countId: string, unknownId: string, data: StockCountUnknownResolve) => Promise<StockCountUnknown>;
  submit: (countId: string) => Promise<StockCountDetail>;
  recount: (countId: string, lineIds: string[]) => Promise<StockCountDetail>;
  approve: (countId: string) => Promise<StockCountDetail>;
  cancel: (countId: string) => Promise<StockCountDetail>;
  // The count as a CSV or Excel file; resolves to a File.
  report: (countId: string, format: ReportFormat) => Promise<unknown>;
};

type Props = {
  countId: string;
  parts: Part[];
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  currentUser: WorkshopUser;
  canCount: boolean;
  canApprove: boolean;
  actions: StockCountActions;
  onClose: () => void;
};

type Loaded = { detail: StockCountDetail | null; error: string };
type Confirming = "approve" | "cancel" | null;

const HIDE_EXPECTED_KEY = "faltkoll.count.hideExpected";

function readHideExpected(): boolean {
  try {
    return localStorage.getItem(HIDE_EXPECTED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHideExpected(hide: boolean) {
  try {
    if (hide) localStorage.setItem(HIDE_EXPECTED_KEY, "1");
    else localStorage.removeItem(HIDE_EXPECTED_KEY);
  } catch {
    // Private browsing: the choice lasts while the page is open.
  }
}

/** One stock count: counting it, reviewing it, or reading it once closed. */
function StockCountView({
  countId,
  parts,
  locations,
  locationsById,
  currentUser,
  canCount,
  canApprove,
  actions,
  onClose,
}: Props) {
  const userDirectory = useUserDirectory();
  const [loaded, setLoaded] = useState<Loaded>({ detail: null, error: "" });
  const [drafts, setDrafts] = useState<CountDrafts>({});
  // The counter's own choice to count blind; kept on the device.
  const [hideExpected, setHideExpected] = useState(readHideExpected);
  const [recountIds, setRecountIds] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const confirmRef = useRef<HTMLDivElement>(null);

  const load = useEffectEvent((id: string) => actions.load(id));
  // Counted on the phone while offline: shown on top of the server's count
  // until sent, then the count is fetched again.
  const queued = useQueuedFor(countId);
  useReloadWhenDelivered(countId, () => {
    actions.load(countId).then(
      (detail) => setLoaded({ detail, error: "" }),
      () => undefined,
    );
  });
  useEffect(() => {
    let cancelled = false;
    load(countId).then(
      (detail) => {
        if (!cancelled) setLoaded({ detail, error: "" });
      },
      (err) => {
        if (!cancelled) setLoaded({ detail: null, error: workshopErrorMessage(err, "Kunde inte hämta inventeringen.") });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [countId]);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  const count = loaded.detail ? withQueuedCounts(loaded.detail, queuedCounts(queued, countId)) : null;
  if (!count) {
    return (
      <div className="list-section workshop-detail">
        <button type="button" onClick={onClose}>
          Alla inventeringar
        </button>
        {loaded.error ? (
          <div className="document-error workshop-form-message">{loaded.error}</div>
        ) : (
          <p>Hämtar inventeringen...</p>
        )}
      </div>
    );
  }

  const open = count.status === "counting" || count.status === "review";
  const counting = count.status === "counting" && canCount;
  const unsaved = pendingEntries(count.lines, pendingFromDrafts(drafts, count.lines)).length;
  const uncounted = count.line_count - count.counted_count;
  const block = approvalBlock(count, canApprove);
  const mayCancel = open && (count.created_by === currentUser.id || canApprove) && canCount;
  const scope = count.location_id ? locationsById.get(count.location_id) : undefined;

  function setDetail(detail: StockCountDetail) {
    setLoaded({ detail, error: "" });
  }

  // Runs a change; afterwards shows `done`, or the error and the count as
  // it is now (someone else may have changed it).
  async function run(change: () => Promise<void>, done: string, failure: string) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await change();
      if (done) setSuccess(done);
    } catch (err) {
      setError(workshopErrorMessage(err, failure));
      try {
        setDetail(await actions.load(countId));
      } catch {
        // The error above is the one to show.
      }
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  async function saveEntries(entries: StockCountEntryCreate[]) {
    if (!count) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const saved = await actions.addEntries(count.id, entries);
      if (saved === null) {
        setSuccess("Räkningen är sparad på telefonen och skickas när du har täckning.");
      } else if (loaded.detail) {
        setDetail(withSavedLines(loaded.detail, saved));
      }
      const savedIds = entries.flatMap((entry) => ("line_id" in entry ? [entry.line_id] : []));
      setDrafts((current) => withoutSaved(current, savedIds));
    } finally {
      setBusy(false);
    }
  }

  async function addUnknown(data: StockCountUnknownCreate) {
    if (!count) return;
    setBusy(true);
    try {
      const unknown = await actions.addUnknown(count.id, data);
      setDetail({
        ...count,
        unknowns: [...count.unknowns, unknown],
        open_unknown_count: count.open_unknown_count + 1,
        counted_by_you: true,
      });
    } finally {
      setBusy(false);
    }
  }

  async function resolveUnknown(unknownId: string, data: StockCountUnknownResolve) {
    if (!count) return;
    setBusy(true);
    try {
      await actions.resolveUnknown(count.id, unknownId, data);
      // A linked item is counted on a line, which may be new.
      setDetail(await actions.load(count.id));
    } finally {
      setBusy(false);
    }
  }

  async function updateLine(lineId: string, data: { reason?: CountReason | null; note?: string | null }) {
    if (!count) return;
    const line = await actions.updateLine(count.id, lineId, data);
    setLoaded((current) =>
      current.detail
        ? {
            ...current,
            detail: {
              ...current.detail,
              lines: current.detail.lines.map((item) => (item.id === line.id ? line : item)),
            },
          }
        : current,
    );
  }

  function pickForRecount(lineId: string, picked: boolean) {
    setRecountIds((current) => {
      const next = new Set(current);
      if (picked) next.add(lineId);
      else next.delete(lineId);
      return next;
    });
  }

  const statusLine = [
    COUNT_KIND_LABELS[count.kind],
    scope ? locationLabel(scope) : "Alla platser",
    count.blind ? "Blindräkning" : "",
    progressText(count),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <div className="list-section workshop-detail count-header">
        <button type="button" onClick={onClose} disabled={busy}>
          Alla inventeringar
        </button>
        <h2>
          {count.name} <span className={`count-status ${count.status}`}>{COUNT_STATUS_LABELS[count.status]}</span>
        </h2>
        <p className="part-picker-hint">{statusLine}</p>
        <p className="part-picker-hint">
          Startad {formatDateTime(count.created_at)} av {byUserLabel(count.created_by, currentUser, userDirectory)}
          {count.submitted_at &&
            `, skickad till granskning ${formatDateTime(count.submitted_at)} av ${byUserLabel(count.submitted_by, currentUser, userDirectory)}`}
          {count.approved_at &&
            `, godkänd ${formatDateTime(count.approved_at)} av ${byUserLabel(count.approved_by, currentUser, userDirectory)}`}
          {count.cancelled_at &&
            `, avbruten ${formatDateTime(count.cancelled_at)} av ${byUserLabel(count.cancelled_by, currentUser, userDirectory)}`}
          .
        </p>
        {count.notes && <p>{count.notes}</p>}
        {count.shows_expected && count.difference_value !== null && count.counted_count > 0 && (
          <p>
            Värde av differenserna (inköpspris): <strong>{formatValue(count.difference_value)}</strong>
          </p>
        )}
        <div className="count-header-actions">
          <button
            type="button"
            onClick={() => void run(async () => setDetail(await actions.load(count.id)), "", "Kunde inte hämta inventeringen.")}
            disabled={busy}
          >
            Uppdatera
          </button>
          {/* Reports are for the office afterwards; folded so counting on a
              phone starts right under the heading. */}
          <details className="count-reports">
            <summary>Rapporter</summary>
            {REPORT_FORMATS.map(({ format, label }) => (
              <DownloadButton
                key={format}
                fetchFile={() => actions.report(count.id, format)}
                fileName={`inventering.${format}`}
                disabled={busy}
              >
                <Download size={16} /> Rapport ({label})
              </DownloadButton>
            ))}
          </details>
        </div>
      </div>

      {error && <div className="notice error">{error}</div>}
      {success && <div className="workshop-success">{success}</div>}
      {queued.some((entry) => entry.state === "pending") && (
        <p className="job-note">
          <span className="pending-tag">Väntar på täckning</span> Det du räknat utan täckning finns med i siffrorna och
          skickas automatiskt.
          {queuedFound(queued, countId) > 0 && ` ${queuedFound(queued, countId)} artiklar på oväntad plats visas när de har skickats.`}
        </p>
      )}

      {counting && (
        <StockCountCounting
          count={count}
          parts={parts}
          locations={locations}
          drafts={drafts}
          onDraftsChange={setDrafts}
          onSave={saveEntries}
          onUnknown={addUnknown}
          hideExpected={hideExpected}
          onHideExpectedChange={(hide) => {
            setHideExpected(hide);
            writeHideExpected(hide);
          }}
          busy={busy}
          userId={currentUser.id}
        />
      )}

      <StockCountLines
        count={count}
        hideExpected={counting && hideExpected}
        canEdit={open && canCount}
        selectable={count.status === "review" && canApprove}
        selected={recountIds}
        onSelect={pickForRecount}
        onUpdate={updateLine}
        busy={busy}
      />

      <StockCountUnknowns
        unknowns={count.unknowns}
        parts={parts}
        currentUser={currentUser}
        canResolve={open && canCount}
        hideStock={!count.shows_expected}
        busy={busy}
        onResolve={resolveUnknown}
      />

      {open && (canCount || canApprove) && (
        <div className="list-section workshop-detail count-actions">
          {counting && (
            <>
              <button
                type="button"
                className="panel-primary-button"
                onClick={() =>
                  void run(
                    async () => setDetail(await actions.submit(count.id)),
                    "Inventeringen är skickad till granskning.",
                    "Kunde inte skicka inventeringen.",
                  )
                }
                disabled={busy || unsaved > 0 || uncounted > 0}
              >
                Skicka till granskning
              </button>
              {unsaved > 0 && <p className="part-picker-hint">Spara räkningen först.</p>}
              {unsaved === 0 && uncounted > 0 && (
                <p className="part-picker-hint">
                  {uncounted} {uncounted === 1 ? "rad är" : "rader är"} inte räknade. Räkna dem, med "0 st (Tom hylla)" om
                  inget finns.
                </p>
              )}
            </>
          )}

          {count.status === "review" && canApprove && (
            <>
              <button
                type="button"
                onClick={() =>
                  void run(
                    async () => {
                      setDetail(await actions.recount(count.id, [...recountIds]));
                      setRecountIds(new Set());
                    },
                    `${recountIds.size} ${recountIds.size === 1 ? "rad skickades" : "rader skickades"} på omräkning.`,
                    "Kunde inte skicka raderna på omräkning.",
                  )
                }
                disabled={busy || recountIds.size === 0}
              >
                Räkna om valda ({recountIds.size})
              </button>
              <button
                type="button"
                className="row-action-success"
                onClick={() => setConfirming("approve")}
                disabled={busy || block !== "" || confirming !== null}
                title={block || undefined}
              >
                Godkänn inventeringen
              </button>
              {block && <p className="part-picker-hint">{block}</p>}
            </>
          )}

          {mayCancel && (
            <button
              type="button"
              className="row-action-danger"
              onClick={() => setConfirming("cancel")}
              disabled={busy || confirming !== null}
            >
              Avbryt inventeringen
            </button>
          )}

          {confirming && (
            <div
              ref={confirmRef}
              className="workshop-warning part-number-confirm"
              role="alertdialog"
              aria-label={confirming === "approve" ? "Bekräfta godkännande" : "Bekräfta avbrytande"}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !busy) setConfirming(null);
              }}
            >
              <p>
                {confirming === "approve"
                  ? approvalConfirmation(count)
                  : `Avbryt ${count.name}? Inget i lagret ändras och det som räknats sparas inte som en inventering. Beslutet kan inte ångras.`}
              </p>
              <div className="row-actions">
                <button
                  type="button"
                  className={confirming === "approve" ? "row-action-success" : "row-action-danger"}
                  onClick={() =>
                    confirming === "approve"
                      ? void run(
                          async () => setDetail(await actions.approve(count.id)),
                          "Inventeringen är godkänd och lagret är justerat.",
                          "Kunde inte godkänna inventeringen.",
                        )
                      : void run(
                          async () => setDetail(await actions.cancel(count.id)),
                          "Inventeringen är avbruten.",
                          "Kunde inte avbryta inventeringen.",
                        )
                  }
                  disabled={busy}
                >
                  {busy ? "Sparar..." : confirming === "approve" ? "Bekräfta godkännande" : "Bekräfta avbrytande"}
                </button>
                <button type="button" onClick={() => setConfirming(null)} disabled={busy}>
                  Tillbaka
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default StockCountView;
