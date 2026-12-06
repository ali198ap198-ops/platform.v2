import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  Part,
  Reconciliation,
  ReconciliationCreate,
  ReconciliationStatus,
  ReviewDecision,
  StockLocation,
  WorkshopUser,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import {
  creatorLabel,
  formatDateTime,
  formatDifference,
  RECONCILIATION_STATUS_LABELS,
  userLabel,
} from "../shared/utils";
import { useUserDirectory } from "../shared/userDirectory";
import {
  canApproveReconciliation,
  isOwnCount,
  isStaleReconciliation,
  OWN_COUNT_HINT,
  reviewConfirmationText,
  STALE_APPROVAL_HINT,
} from "./reviewConfirmation";
import PartPicker from "./PartPicker";
import LocationSelect from "./LocationSelect";
import DateTimeCell from "../shared/DateTimeCell";
import { balanceAt, flaggedAt, locationForPart, locationLabel } from "../shared/locations";
import { formatNumber, formatQuantity, parseQuantity, quantityProblem, quantityStep } from "../shared/quantities";
import LotFields from "./LotFields";
import { usePartLots } from "./partLots";
import { EMPTY_LOT_DRAFT, findLot, lotRequest, lotsAt, todayIso, trackingOf, type LotDraft } from "../shared/lots";

type PendingReview = { item: Reconciliation; decision: ReviewDecision };

type ReconciliationsTabProps = {
  reconciliations: Reconciliation[];
  parts: Part[];
  partsById: Map<string, Part>;
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  currentUser: WorkshopUser;
  /** COUNT_STOCK: may register a count. */
  canCount: boolean;
  /** APPROVE_COUNTS: may approve or reject a count. */
  mayReview: boolean;
  onCreate: (data: ReconciliationCreate) => Promise<void>;
  onReview: (id: string, decision: ReviewDecision) => Promise<void>;
};

const SECTIONS: { status: ReconciliationStatus; title: string; empty: string }[] = [
  {
    status: "pending",
    title: "Väntar på granskning",
    empty: "Inga avstämningar väntar på granskning.",
  },
  { status: "approved", title: "Godkända", empty: "Inga godkända avstämningar." },
  { status: "rejected", title: "Avslagna", empty: "Inga avslagna avstämningar." },
];

function ReconciliationsTab({
  reconciliations,
  parts,
  partsById,
  locations,
  locationsById,
  currentUser,
  canCount,
  mayReview,
  onCreate,
  onReview,
}: ReconciliationsTabProps) {
  const userDirectory = useUserDirectory();
  const [partId, setPartId] = useState<string | null>(null);
  // The counted location; chosen when the part is, from where it is kept.
  const [locationId, setLocationId] = useState("");
  const [actualQuantity, setActualQuantity] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  // A review is only sent after it has been confirmed: both decisions are
  // final, and approval overwrites the stock.
  const [pendingReview, setPendingReview] = useState<PendingReview | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [lotDraft, setLotDraft] = useState<LotDraft>(EMPTY_LOT_DRAFT);

  const actualRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  // The confirmation only applies while its reconciliation is still pending.
  // If a refresh shows it reviewed (e.g. by someone else), it disappears
  // instead of leaving every review button disabled.
  const activeReview =
    pendingReview &&
    reconciliations.some(
      (item) => item.id === pendingReview.item.id && item.status === "pending",
    )
      ? pendingReview
      : null;

  // Move focus to the confirmation so it is announced and keyboard users can
  // confirm or cancel directly.
  const activeReviewId = activeReview?.item.id ?? null;
  const activeDecision = activeReview?.decision ?? null;
  useEffect(() => {
    if (activeReviewId) confirmRef.current?.focus();
  }, [activeReviewId, activeDecision]);

  // Same as for withdrawals: move focus synchronously after the part is
  // chosen so a count typed right after Enter is not lost.
  useLayoutEffect(() => {
    if (partId) actualRef.current?.focus();
  }, [partId]);

  const selectedPart = partId ? partsById.get(partId) ?? null : null;
  const { lots: knownLots } = usePartLots(selectedPart);
  const tracking = trackingOf(selectedPart);
  const actualValue = parseQuantity(actualQuantity, selectedPart, true);
  const actualValid = actualValue !== null;
  const counted = locationsById.get(locationId);
  // A part with batch or serial numbers is counted one lot at a time.
  const lotReq = selectedPart
    ? lotRequest(selectedPart, "count", lotDraft, actualValue, knownLots)
    : { lots: null, quantity: null, problem: null };
  const countedLot = lotReq.lots?.[0] ?? null;
  const lotHere = countedLot
    ? lotsAt(knownLots, locationId).find(({ lot }) => lot.id === findLot(knownLots, countedLot.number)?.id)
    : undefined;
  const expected = selectedPart
    ? countedLot
      ? lotHere?.quantity ?? 0
      : balanceAt(selectedPart, locationId)
    : 0;
  const lotLabel = (number: string) => `${tracking === "serial" ? "serienummer" : "batch"} ${number}`;
  const serialTooMany = tracking === "serial" && actualValue !== null && actualValue > 1;
  const placeName = (id: string) => {
    const location = locationsById.get(id);
    return location ? locationLabel(location) : "okänd plats";
  };

  function selectPart(part: Part | null) {
    setPartId(part?.id ?? null);
    // A flagged location is usually the one to count.
    const flagged = part?.stock_balances.find((balance) => balance.needs_count);
    setLocationId(flagged?.location_id ?? (part ? locationForPart(locations, part)?.id ?? "" : ""));
    setLotDraft(EMPTY_LOT_DRAFT);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPart || actualValue === null || !locationId || lotReq.problem || serialTooMany || saving) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await onCreate({
        part_id: selectedPart.id,
        actual_quantity: actualValue,
        notes: notes.trim() || null,
        location_id: locationId,
        lot_number: countedLot?.number ?? null,
        best_before: countedLot?.best_before ?? null,
      });
      setSuccess(
        `Räkningen för ${selectedPart.article_number}${countedLot ? ` ${lotLabel(countedLot.number)}` : ""} på ${placeName(locationId)} registrerades och väntar på granskning. Lagret är oförändrat.`
      );
      setPartId(null);
      setLocationId("");
      setActualQuantity("");
      setNotes("");
      setLotDraft(EMPTY_LOT_DRAFT);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte registrera avstämningen."));
    } finally {
      setSaving(false);
    }
  }

  function requestReview(item: Reconciliation, decision: ReviewDecision) {
    setError("");
    setSuccess("");
    setPendingReview({ item, decision });
  }

  async function handleReview(item: Reconciliation, decision: ReviewDecision) {
    const part = partsById.get(item.part_id);

    setReviewingId(item.id);
    setError("");
    setSuccess("");

    try {
      await onReview(item.id, decision);
      setSuccess(
        decision === "approved"
          ? `Avstämningen godkändes. Saldot för ${part?.article_number ?? "artikeln"} på ${placeName(item.location_id)} är nu ${formatQuantity(item.actual_quantity, part?.unit)}.`
          : "Avstämningen avslogs. Lagret är oförändrat."
      );
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte granska avstämningen."));
    } finally {
      setReviewingId(null);
      setPendingReview(null);
    }
  }

  return (
    <>
      {canCount && (
        <form className="user-create-card" onSubmit={handleSubmit}>
          <h2>Registrera lageravstämning</h2>
          <p className="part-picker-hint">
            Ange det antal som faktiskt finns på platsen, t.ex. en hylla eller en servicebil. Lagret
            ändras inte förrän avstämningen har godkänts.
          </p>

          <div className="user-form-grid">
            <div className="workshop-field">
              <span>Artikel</span>
              <PartPicker
                parts={parts}
                selectedPart={selectedPart}
                onSelect={selectPart}
                disabled={saving}
              />
            </div>

            <label>
              Plats
              <LocationSelect
                locations={locations}
                value={locationId}
                part={selectedPart}
                onChange={(id) => {
                  setLocationId(id);
                  setLotDraft(EMPTY_LOT_DRAFT);
                }}
                disabled={saving || !selectedPart}
              />
            </label>

            {selectedPart && tracking !== "none" && (
              <LotFields
                part={selectedPart}
                mode="count"
                lots={knownLots}
                locationId={locationId}
                draft={lotDraft}
                onChange={setLotDraft}
                quantity={actualValue}
                today={todayIso()}
                disabled={saving}
              />
            )}

            <label>
              Faktiskt antal{selectedPart ? ` (${selectedPart.unit})` : ""}
              <input
                ref={actualRef}
                className="user-role-select"
                type="number"
                min={0}
                step={quantityStep(selectedPart)}
                value={actualQuantity}
                onChange={(event) => setActualQuantity(event.target.value)}
                disabled={saving || !selectedPart}
                required
              />
            </label>

            <label>
              Kommentar (valfri)
              <input
                className="user-role-select"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                disabled={saving || !selectedPart}
              />
            </label>
          </div>

          {selectedPart && counted && actualValue !== null && (tracking === "none" || countedLot) && (
            <p className="part-picker-hint">
              Registrerat saldo
              {countedLot ? ` för ${lotLabel(countedLot.number)}` : ""} på {locationLabel(counted)}{" "}
              {formatQuantity(expected, selectedPart.unit)}, räknat{" "}
              {formatQuantity(actualValue, selectedPart.unit)}: differens{" "}
              {formatDifference(expected, actualValue)}.
              {flaggedAt(selectedPart, locationId) && " Platsen är flaggad för inventering."}
            </p>
          )}
          {selectedPart && quantityProblem(actualQuantity, selectedPart, true) && (
            <div className="workshop-warning workshop-form-message">
              {quantityProblem(actualQuantity, selectedPart, true)}
            </div>
          )}
          {serialTooMany && (
            <div className="workshop-warning workshop-form-message">
              Ett serienummer är en enhet: räkna 1 om det finns, annars 0.
            </div>
          )}
          {selectedPart && lotReq.problem && lotDraft.choice !== "" && (
            <div className="workshop-warning workshop-form-message">{lotReq.problem}</div>
          )}

          <button
            className="user-primary-button"
            type="submit"
            disabled={
              saving || !selectedPart || !actualValid || !locationId || Boolean(lotReq.problem) || serialTooMany
            }
          >
            {saving ? "Registrerar..." : "Registrera avstämning"}
          </button>
        </form>
      )}

      {error && <div className="document-error">{error}</div>}
      {success && <div className="workshop-success">{success}</div>}

      {SECTIONS.map((section) => {
        const items = reconciliations.filter((item) => item.status === section.status);
        const reviewed = section.status !== "pending";
        // Columns in the pending table, for the warning and confirmation rows
        // that span it: Registrerad, Registrerad av, Artikel, Plats,
        // Förväntat, Räknat, Differens, Kommentar, Status, plus Åtgärd for
        // approvers. Update this when a column is added or removed.
        const fullWidth = mayReview ? 10 : 9;

        return (
          <div className="users-list-section workshop-detail" key={section.status}>
            <h2>
              {section.title} ({items.length})
            </h2>

            {items.length === 0 ? (
              <p>{section.empty}</p>
            ) : (
              <div className="users-table-wrap">
                <table className="users-table reconciliation-table">
                  <thead>
                    <tr>
                      <th>Registrerad</th>
                      <th>Registrerad av</th>
                      <th>Artikel</th>
                      <th>Plats</th>
                      <th className="num">Förväntat</th>
                      <th className="num">Räknat</th>
                      <th className="num">Differens</th>
                      <th>Kommentar</th>
                      <th>Status</th>
                      {reviewed && <th>Granskad av</th>}
                      {!reviewed && mayReview && <th>Åtgärd</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const part = partsById.get(item.part_id);
                      const difference = item.actual_quantity - item.expected_quantity;
                      const stale = isStaleReconciliation(item, part);
                      const own = isOwnCount(item, currentUser.id);
                      const canApprove = canApproveReconciliation(item, part) && !own;
                      const confirming =
                        activeReview?.item.id === item.id ? activeReview : null;
                      const reviewBusy = reviewingId !== null || activeReview !== null;

                      return (
                        <Fragment key={item.id}>
                          <tr className={stale ? "has-stale-warning" : ""}>
                            <DateTimeCell value={item.created_at} />
                            <td>{creatorLabel(item.created_by, currentUser, userDirectory)}</td>
                            <td className="article-cell">
                              {part ? (
                                <>
                                  <strong>{part.article_number}</strong>
                                  <span>{part.name}</span>
                                </>
                              ) : (
                                "Okänd artikel"
                              )}
                              {item.lot_number && (
                                <span className="part-row-description">
                                  {part?.tracking === "serial" ? "Serienr" : "Batch"} {item.lot_number}
                                  {item.lot_best_before ? `, bäst före ${item.lot_best_before}` : ""}
                                </span>
                              )}
                            </td>
                            <td>{placeName(item.location_id)}</td>
                            <td className="num">{formatNumber(item.expected_quantity)}</td>
                            <td className="num">{formatNumber(item.actual_quantity)}</td>
                            <td
                              className={
                                difference < 0
                                  ? "num workshop-diff negative"
                                  : difference > 0
                                    ? "num workshop-diff positive"
                                    : "num workshop-diff"
                              }
                            >
                              {formatDifference(item.expected_quantity, item.actual_quantity)}
                            </td>
                            <td className="notes-cell">{item.notes || "–"}</td>
                            <td>
                              <span className={`reconciliation-status ${item.status}`}>
                                {RECONCILIATION_STATUS_LABELS[item.status]}
                              </span>
                            </td>
                            {reviewed && (
                              <td>
                                {userLabel(item.reviewed_by, currentUser, userDirectory)}
                                <div className="part-picker-hint">
                                  {formatDateTime(item.reviewed_at)}
                                </div>
                              </td>
                            )}
                            {!reviewed && mayReview && (
                              <td>
                                <div className="user-row-actions reconciliation-actions">
                                  <button
                                    type="button"
                                    className="user-enable-button"
                                    onClick={() => requestReview(item, "approved")}
                                    disabled={reviewBusy || !canApprove}
                                    title={own ? OWN_COUNT_HINT : canApprove ? undefined : STALE_APPROVAL_HINT}
                                  >
                                    Godkänn
                                  </button>
                                  <button
                                    type="button"
                                    className="user-disable-button"
                                    onClick={() => requestReview(item, "rejected")}
                                    disabled={reviewBusy}
                                  >
                                    Avslå
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                          {stale && (
                            // Full-width row: the warning is read in full
                            // instead of being squeezed into the article column.
                            <tr className="workshop-stale-row">
                              <td colSpan={fullWidth}>
                                <div className="workshop-stale">
                                  Saldot för {part?.article_number} på {placeName(item.location_id)} har
                                  ändrats sedan räkningen ({formatNumber(item.expected_quantity)} → nu{" "}
                                  {formatNumber(part ? balanceAt(part, item.location_id) : 0)}). Godkännande
                                  är spärrat – avslå och registrera en ny räkning.
                                </div>
                              </td>
                            </tr>
                          )}
                          {confirming && (
                            // Shown right under the row, next to the buttons
                            // that opened it.
                            <tr className="workshop-stale-row">
                              <td colSpan={fullWidth}>
                                <div
                                  ref={confirmRef}
                                  className="workshop-warning part-number-confirm"
                                  role="alertdialog"
                                  aria-label="Bekräfta granskning av avstämning"
                                  tabIndex={-1}
                                  onKeyDown={(event) => {
                                    if (event.key === "Escape" && reviewingId === null) {
                                      setPendingReview(null);
                                    }
                                  }}
                                >
                                  <p>
                                    {reviewConfirmationText(
                                      item,
                                      part,
                                      confirming.decision,
                                      placeName(item.location_id),
                                    )}
                                  </p>
                                  <div className="user-row-actions">
                                    <button
                                      type="button"
                                      className={
                                        confirming.decision === "approved"
                                          ? "user-enable-button"
                                          : "user-disable-button"
                                      }
                                      onClick={() =>
                                        void handleReview(item, confirming.decision)
                                      }
                                      disabled={
                                        reviewingId !== null ||
                                        (confirming.decision === "approved" && !canApprove)
                                      }
                                    >
                                      {reviewingId === item.id
                                        ? "Sparar..."
                                        : confirming.decision === "approved"
                                          ? "Bekräfta godkännande"
                                          : "Bekräfta avslag"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setPendingReview(null)}
                                      disabled={reviewingId !== null}
                                    >
                                      Avbryt
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export default ReconciliationsTab;
