import { Suspense, lazy, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ImageOff, ScanBarcode, Trash2, Upload } from "lucide-react";
import type { Part, PartBarcodeCreate, PartUpdate, ReconciliationCreate, StockLocation, Supplier, WorkshopUser } from "../shared/types";
import ScrapSection from "./ScrapSection";
import { useApiQuery } from "../api/query";
import { workshopErrorMessage } from "../shared/messages";
import { COMMON_UNITS, draftFromPart, draftProblems, partUpdate, type PartDraft } from "./partForm";
import { formatQuantity, parseQuantity, quantityProblem } from "../shared/quantities";
import {
  SYMBOLOGY_LABELS,
  barcodeProblem,
  guessSymbology,
  type BarcodeSymbology,
} from "./barcodes";
import { formatMoney } from "../shared/jobLogic";
import LocationSelect from "./LocationSelect";
import StockHistory, { type LoadMovements } from "./StockHistory";
import { KIND_LABELS, defaultLocation, locationLabel } from "../shared/locations";
import PartLotsSection, { type LotActions } from "./PartLotsSection";
import LabelsButton from "./LabelsButton";
import { TRACKING_LABELS, trackingOf } from "../shared/lots";

// The camera reader is large: loaded the first time someone scans here.
const BarcodeScanner = lazy(() => import("../shared/BarcodeScanner"));

export type PartCardActions = {
  update: (partId: string, data: PartUpdate) => Promise<void>;
  addBarcode: (partId: string, data: PartBarcodeCreate) => Promise<void>;
  removeBarcode: (partId: string, barcodeId: string) => Promise<void>;
  setImage: (partId: string, file: File) => Promise<void>;
  removeImage: (partId: string) => Promise<void>;
  loadImage: (partId: string, imageFile: string) => Promise<Blob>;
  lots: LotActions;
  // Write off goods: a reconciliation to approve (null: not allowed).
  scrap: ((data: ReconciliationCreate) => Promise<void>) | null;
};

type Props = {
  part: Part;
  partsById: Map<string, Part>;
  locations: StockLocation[];
  locationsById: Map<string, StockLocation>;
  loadMovements: LoadMovements;
  currentUser: WorkshopUser;
  canManage: boolean;
  actions: PartCardActions;
  onClose: () => void;
};

const IMAGE_TYPES = "image/jpeg,image/png,image/webp";
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

// The part card: details and prices, barcodes and the image. Everyone with
// access to the stock can read it; parts managers get the forms. The
// backend enforces the same permissions.
function PartCardPanel({
  part,
  partsById,
  locations,
  locationsById,
  loadMovements,
  currentUser,
  canManage,
  actions,
  onClose,
}: Props) {
  const [draft, setDraft] = useState<PartDraft>(() => draftFromPart(part));
  const suppliers = useApiQuery<Supplier[]>("/workshop/suppliers").data ?? [];
  const supplier = suppliers.find((item) => item.id === part.supplier_id);
  // A tracking change (the lots section) can turn best-before dates on or
  // off; the form follows it, so saving other details never undoes it.
  const tracingNow = `${trackingOf(part)}/${part.tracks_best_before ?? false}`;
  const [tracing, setTracing] = useState(tracingNow);
  if (tracing !== tracingNow) {
    setTracing(tracingNow);
    setDraft({ ...draft, tracking: trackingOf(part), bestBefore: part.tracks_best_before ?? false });
  }
  const [code, setCode] = useState("");
  const [symbology, setSymbology] = useState<BarcodeSymbology>("ean13");
  const [packageName, setPackageName] = useState("");
  const [factor, setFactor] = useState("1");
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // The image is fetched with the session (it needs the access token) and
  // shown from an object URL. Loaded per image_file, so a new upload is
  // fetched once; the URL is released when it is replaced or the panel
  // closes.
  const [image, setImage] = useState<{ file: string; url: string } | null>(null);
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  });
  useEffect(() => {
    const file = part.image_file;
    if (!file) return;
    let cancelled = false;
    let url = "";
    actionsRef.current
      .loadImage(part.id, file)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setImage({ file, url });
      })
      .catch(() => {
        if (!cancelled) setImage(null);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [part.id, part.image_file]);
  const imageUrl = image && image.file === part.image_file ? image.url : null;

  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  // Stable, so the scanner does not restart the camera on every render.
  const handleScanned = useCallback((scanned: string) => {
    setScanning(false);
    setCode(scanned);
    setSymbology(guessSymbology(scanned));
  }, []);
  const closeScanner = useCallback(() => setScanning(false), []);

  const problems = draftProblems(draft);
  const update = partUpdate(part, draft);
  const unitInfo = { unit: part.unit, whole_units: part.whole_units };
  const codeProblem = code.trim() ? barcodeProblem(symbology, code) : "";
  const factorValue = parseQuantity(factor, unitInfo);
  const barcodeReady = code.trim() !== "" && !codeProblem && factorValue !== null;

  async function run(action: () => Promise<void>, done: string, failed: string) {
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await action();
      setSuccess(done);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, failed));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!update || saving) return;
    await run(() => actions.update(part.id, update), "Artikeln är sparad.", "Kunde inte spara artikeln.");
  }

  async function addBarcode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!barcodeReady || factorValue === null || saving) return;
    const saved = await run(
      () =>
        actions.addBarcode(part.id, {
          code: code.trim(),
          symbology,
          package: packageName.trim() || null,
          factor: factorValue,
        }),
      `Streckkoden ${code.trim()} är tillagd.`,
      "Kunde inte lägga till streckkoden.",
    );
    if (saved) {
      setCode("");
      setPackageName("");
      setFactor("1");
    }
  }

  function chooseImage(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setError("Bilden är större än 15 MB. Välj en mindre bild.");
      return;
    }
    void run(() => actions.setImage(part.id, file), "Bilden är sparad.", "Kunde inte spara bilden.");
  }

  return (
    <section ref={sectionRef} className="part-number-panel part-card" aria-label={`Artikelkort för ${part.article_number}`}>
      <div className="workshop-list-heading">
        <h2>
          Artikelkort – {part.article_number} {part.name}
        </h2>
        <button type="button" className="button secondary" onClick={onClose}>
          Stäng
        </button>
      </div>

      {error && <div className="document-error workshop-form-message">{error}</div>}
      {success && <div className="workshop-success workshop-form-message">{success}</div>}

      <div className="part-card-top">
        <div className="part-card-image">
          {imageUrl ? (
            <img src={imageUrl} alt={part.name} />
          ) : (
            <div className="part-card-noimage">
              <ImageOff size={28} />
              <span>{part.has_image ? "Hämtar bilden..." : "Ingen bild"}</span>
            </div>
          )}
          {canManage && (
            <div className="row-actions">
              <label className="part-card-button">
                <Upload size={15} /> {part.has_image ? "Byt bild" : "Lägg till bild"}
                <input
                  type="file"
                  accept={IMAGE_TYPES}
                  hidden
                  disabled={saving}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    chooseImage(file);
                  }}
                />
              </label>
              {part.has_image && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void run(() => actions.removeImage(part.id), "Bilden är borttagen.", "Kunde inte ta bort bilden.")
                  }
                >
                  Ta bort bild
                </button>
              )}
            </div>
          )}
        </div>

        <dl className="part-card-facts">
          <dt>Lagersaldo</dt>
          <dd>
            {formatQuantity(part.stock_quantity, part.unit)}
            {part.below_minimum && <span className="part-number-badge warn">Under miniminivå</span>}
            {part.needs_count && <span className="part-number-badge warn">Behöver räknas</span>}
          </dd>
          <dt>Plats</dt>
          <dd>
            {part.default_location_id
              ? locationsById.get(part.default_location_id)?.path ?? part.location
              : `Standardplatsen${defaultLocation(locations) ? ` (${defaultLocation(locations)!.path})` : ""}`}
          </dd>
          <dt>Saldo per plats</dt>
          <dd>
            {part.stock_balances.length === 0 ? (
              "Inget saldo"
            ) : (
              <ul className="part-balances">
                {part.stock_balances.map((balance) => {
                  const location = locationsById.get(balance.location_id);
                  return (
                    <li key={balance.location_id}>
                      <span>
                        {location?.kind === "vehicle" ? `${KIND_LABELS.vehicle}: ` : ""}
                        {location ? locationLabel(location) : balance.location_code}
                      </span>
                      <span className={balance.quantity < 0 ? "workshop-diff negative" : ""}>
                        {formatQuantity(balance.quantity, part.unit)}
                      </span>
                      {balance.needs_count && <span className="part-number-badge warn">Behöver räknas</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </dd>
          <dt>Spårning</dt>
          <dd>
            {TRACKING_LABELS[trackingOf(part)]}
            {part.tracks_best_before ? ", med bäst före-datum" : ""}
          </dd>
          <dt>Miniminivå</dt>
          <dd>{part.min_level === null ? "Ingen" : formatQuantity(part.min_level, part.unit)}</dd>
          {part.max_level != null && (
            <>
              <dt>Maxnivå</dt>
              <dd>{formatQuantity(part.max_level, part.unit)}</dd>
            </>
          )}
          <dt>Leverantör</dt>
          <dd>
            {supplier ? supplier.name : part.supplier_id ? "Arkiverad leverantör" : "Ingen vald"}
            {part.supplier_article_number ? ` · art.nr ${part.supplier_article_number}` : ""}
            {part.lead_time_days != null ? ` · ${part.lead_time_days} dagars leveranstid` : ""}
          </dd>
          <dt>Försäljningspris</dt>
          <dd>{formatMoney(part.unit_price)} per {part.unit}</dd>
          <dt>Inköpspris</dt>
          <dd>{part.purchase_price === null ? "Inte angivet" : `${formatMoney(part.purchase_price)} per ${part.unit}`}</dd>
        </dl>
      </div>

      {actions.scrap && <ScrapSection part={part} locationsById={locationsById} onScrap={actions.scrap} />}

      <PartLotsSection
        part={part}
        locationsById={locationsById}
        canManage={canManage}
        actions={actions.lots}
        currentUser={currentUser}
      />

      {canManage && (
        <form className="part-card-form" onSubmit={saveDetails}>
          <h3>Uppgifter och priser</h3>
          <div className="panel-form-grid">
            <label>
              Namn
              <input
                className="panel-select"
                value={draft.name}
                maxLength={255}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label>
              Beskrivning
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
                list="part-units"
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
            {trackingOf(part) !== "none" && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={draft.bestBefore}
                  onChange={(event) => setDraft({ ...draft, bestBefore: event.target.checked })}
                />
                Bäst före-datum krävs vid inleverans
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
              Inköpspris (kr, exkl. moms)
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.purchasePrice}
                placeholder="Inte angivet"
                onChange={(event) => setDraft({ ...draft, purchasePrice: event.target.value })}
              />
            </label>
            <label>
              Plats (där artikeln förvaras)
              <LocationSelect
                locations={locations}
                value={draft.locationId}
                emptyLabel="Standardplatsen"
                onChange={(locationId) => setDraft({ ...draft, locationId })}
              />
            </label>
            <label>
              Miniminivå ({draft.unit.trim() || "st"})
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.minLevel}
                placeholder="Ingen"
                onChange={(event) => setDraft({ ...draft, minLevel: event.target.value })}
              />
            </label>
            <label>
              Beställ upp till ({draft.unit.trim() || "st"})
              <input
                className="panel-select"
                inputMode="decimal"
                value={draft.maxLevel}
                placeholder="Dubbla miniminivån"
                onChange={(event) => setDraft({ ...draft, maxLevel: event.target.value })}
              />
            </label>
            <label>
              Leverantör
              <select
                className="panel-select"
                value={draft.supplierId}
                onChange={(event) => setDraft({ ...draft, supplierId: event.target.value })}
              >
                <option value="">Ingen vald</option>
                {suppliers
                  .filter((item) => !item.archived_at || item.id === draft.supplierId)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Leverantörens artikelnummer
              <input
                className="panel-select"
                value={draft.supplierArticleNumber}
                placeholder="Inte angivet"
                onChange={(event) => setDraft({ ...draft, supplierArticleNumber: event.target.value })}
              />
            </label>
            <label>
              Leveranstid (dagar)
              <input
                className="panel-select"
                inputMode="numeric"
                value={draft.leadTimeDays}
                placeholder="Inte angivet"
                onChange={(event) => setDraft({ ...draft, leadTimeDays: event.target.value })}
              />
            </label>
          </div>
          <datalist id="part-units">
            {COMMON_UNITS.map((unit) => (
              <option key={unit} value={unit} />
            ))}
          </datalist>
          {problems.length > 0 && (
            <div className="workshop-warning workshop-form-message">{problems.join(" ")}</div>
          )}
          <button className="panel-primary-button" type="submit" disabled={saving || !update}>
            {saving ? "Sparar..." : "Spara ändringar"}
          </button>
        </form>
      )}

      <h3>Streckkoder</h3>
      <div className="download-row">
        <LabelsButton kind="parts" ids={[part.id]}>
          Skriv ut etikett
        </LabelsButton>
      </div>
      {part.barcodes.length === 0 ? (
        <p className="part-picker-hint">
          Inga streckkoder. Artikeln hittas på artikelnummer{part.aliases?.length ? " och alias" : ""}.
        </p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Kod</th>
                <th>Typ</th>
                <th>Gäller</th>
                <th>En skanning ger</th>
                {canManage && <th aria-label="Åtgärder" />}
              </tr>
            </thead>
            <tbody>
              {part.barcodes.map((barcode) => (
                <tr key={barcode.id}>
                  <td className="part-number-cell">
                    <strong>{barcode.code}</strong>
                  </td>
                  <td>{SYMBOLOGY_LABELS[barcode.symbology] ?? barcode.symbology}</td>
                  <td>{barcode.package ?? "En enhet"}</td>
                  <td>{formatQuantity(barcode.factor, part.unit)}</td>
                  {canManage && (
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          disabled={saving}
                          aria-label={`Ta bort streckkoden ${barcode.code}`}
                          onClick={() =>
                            void run(
                              () => actions.removeBarcode(part.id, barcode.id),
                              `Streckkoden ${barcode.code} är borttagen.`,
                              "Kunde inte ta bort streckkoden.",
                            )
                          }
                        >
                          <Trash2 size={15} /> Ta bort
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && (
        <form className="part-card-form" onSubmit={addBarcode}>
          <h3>Ny streckkod</h3>
          <div className="panel-form-grid">
            <label>
              Kod
              <span className="part-card-code">
                <input
                  className="panel-select"
                  value={code}
                  maxLength={100}
                  autoComplete="off"
                  onChange={(event) => {
                    setCode(event.target.value);
                    setSymbology(guessSymbology(event.target.value));
                  }}
                />
                <button type="button" className="part-card-button" onClick={() => setScanning(true)}>
                  <ScanBarcode size={15} /> Skanna
                </button>
              </span>
            </label>
            <label>
              Typ
              <select
                className="panel-select"
                value={symbology}
                onChange={(event) => setSymbology(event.target.value as BarcodeSymbology)}
              >
                {Object.entries(SYMBOLOGY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Förpackning (tom för en enhet)
              <input
                className="panel-select"
                value={packageName}
                maxLength={30}
                placeholder="t.ex. kartong"
                onChange={(event) => setPackageName(event.target.value)}
              />
            </label>
            <label>
              Antal {part.unit} per skanning
              <input
                className="panel-select"
                inputMode="decimal"
                value={factor}
                onChange={(event) => setFactor(event.target.value)}
              />
            </label>
          </div>
          {(codeProblem || quantityProblem(factor, unitInfo)) && (
            <div className="workshop-warning workshop-form-message">
              {codeProblem || quantityProblem(factor, unitInfo)}
            </div>
          )}
          <button className="panel-primary-button" type="submit" disabled={saving || !barcodeReady}>
            Lägg till streckkod
          </button>
        </form>
      )}

      {scanning && (
        <Suspense fallback={<p className="job-note">Startar kameran...</p>}>
          <BarcodeScanner onCode={handleScanned} onClose={closeScanner} />
        </Suspense>
      )}
      <h3>Lagerhistorik</h3>
      <StockHistory
        filter={{ part_id: part.id }}
        load={loadMovements}
        partsById={partsById}
        locationsById={locationsById}
        currentUser={currentUser}
        version={part}
      />
    </section>
  );
}

export default PartCardPanel;
