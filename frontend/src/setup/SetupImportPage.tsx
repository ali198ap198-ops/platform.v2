import { useRef, useState, type DragEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckCircle2, Download, FileSpreadsheet } from "lucide-react";
import { PATHS, warehousePath } from "../app/navigation";
import { can } from "../shared/roles";
import { workshopErrorMessage } from "../shared/messages";
import type { UserRole } from "../shared/roles";
import type { ApiRequest } from "../shared/types";
import {
  ENTITY_HINTS,
  ENTITY_LABELS,
  SETUP_ENTITIES,
  SETUP_FIELDS,
  TEMPLATE_NAMES,
  changeText,
  checkStillValid,
  cleanMapping,
  exampleValue,
  guessedFromValues,
  recognisedText,
  mappingProblems,
  problemText,
  resultDetails,
  resultSummary,
  templateCsv,
  type FileDescription,
  type Mapping,
  type SetupEntity,
  type SetupResult,
} from "./setupImport";

const BASE = "/workshop/setup-import";
const MAX_BYTES = 5 * 1024 * 1024;

type Props = { apiRequest: ApiRequest; role: UserRole };

type Checked = { file: File; entity: SetupEntity; mapping: Mapping; result: SetupResult };

function allowedFor(role: UserRole): SetupEntity[] {
  return SETUP_ENTITIES.filter((entity) => can(role, entity === "parts" ? "manage_parts" : "manage_registry"));
}

const DONE_LINKS: Record<SetupEntity, { to: string; label: string }> = {
  parts: { to: warehousePath("parts"), label: "Till artiklarna" },
  customers: { to: PATHS.registry, label: "Till kundlistan" },
  machines: { to: PATHS.machines, label: "Till maskinerna" },
};

// Lägg upp lagret: the company's articles with balances, its customers
// and machines, read from an Excel or CSV file in three steps. The app
// suggests the columns and checks the whole file before anything is saved.
function SetupImportPage({ apiRequest, role }: Props) {
  const allowed = allowedFor(role);
  const [params] = useSearchParams();
  const asked = params.get("lista") as SetupEntity | null;
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState<FileDescription | null>(null);
  const [entity, setEntity] = useState<SetupEntity>(asked && allowed.includes(asked) ? asked : (allowed[0] ?? "parts"));
  const [mapping, setMapping] = useState<Mapping>({});
  const [checked, setChecked] = useState<Checked | null>(null);
  const [saved, setSaved] = useState<SetupResult | null>(null);
  const [busy, setBusy] = useState<"" | "read" | "check" | "save">("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Only the answer to the latest check is shown.
  const latest = useRef(0);

  async function check(nextFile: File, nextEntity: SetupEntity, nextMapping: Mapping) {
    if (mappingProblems(nextEntity, nextMapping).length) return;
    const id = ++latest.current;
    setBusy("check");
    setError("");
    try {
      const form = new FormData();
      form.append("file", nextFile);
      form.append("entity", nextEntity);
      form.append("mapping", JSON.stringify(cleanMapping(nextEntity, nextMapping)));
      const result = (await apiRequest(`${BASE}/check`, { method: "POST", body: form, queue: false })) as SetupResult;
      if (id === latest.current) setChecked({ file: nextFile, entity: nextEntity, mapping: nextMapping, result });
    } catch (err) {
      if (id === latest.current) setError(workshopErrorMessage(err, "Kunde inte kontrollera filen."));
    } finally {
      if (id === latest.current) setBusy("");
    }
  }

  async function choose(next: File | undefined) {
    if (!next) return;
    setSaved(null);
    setChecked(null);
    setError("");
    if (next.size > MAX_BYTES) {
      setError("Filen är större än 5 MB. Dela upp den i flera filer.");
      return;
    }
    setBusy("read");
    try {
      const form = new FormData();
      form.append("file", next);
      const read = (await apiRequest(`${BASE}/read`, { method: "POST", body: form, queue: false })) as FileDescription;
      const nextEntity = asked && allowed.includes(asked) ? asked : read.entity;
      setFile(next);
      setDescription(read);
      setEntity(nextEntity);
      setMapping(read.suggestions[nextEntity]);
      setBusy("");
      await check(next, nextEntity, read.suggestions[nextEntity]);
    } catch (err) {
      setBusy("");
      setFile(null);
      setDescription(null);
      setError(workshopErrorMessage(err, "Kunde inte läsa filen."));
    } finally {
      if (input.current) input.current.value = "";
    }
  }

  function pickEntity(next: SetupEntity) {
    if (!description || !file) return;
    const nextMapping = description.suggestions[next];
    setEntity(next);
    setMapping(nextMapping);
    setSaved(null);
    void check(file, next, nextMapping);
  }

  function pickColumn(field: string, column: string) {
    const next = { ...mapping, [field]: column || null };
    setMapping(next);
    setSaved(null);
    if (file) void check(file, entity, next);
  }

  async function save() {
    if (!file) return;
    setBusy("save");
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("entity", entity);
      form.append("mapping", JSON.stringify(cleanMapping(entity, mapping)));
      const result = (await apiRequest(`${BASE}/save`, { method: "POST", body: form, queue: false })) as SetupResult;
      if (result.saved) {
        setSaved(result);
        setChecked(null);
        setFile(null);
        setDescription(null);
      } else {
        setChecked({ file, entity, mapping, result });
      }
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte lägga in filen."));
    } finally {
      setBusy("");
    }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void choose(event.dataTransfer.files[0]);
  }

  const problems = description ? mappingProblems(entity, mapping) : [];
  const current = checkStillValid(checked, file, entity, mapping) ? checked?.result ?? null : null;
  const toSave = current ? current.created + current.updated : 0;
  const noun = ENTITY_LABELS[entity].noun;

  return (
    <div className="page setup-page">
      <h1>Lägg upp lagret</h1>
      <p className="muted setup-intro">
        Läs in era artiklar med saldo, era kunder och deras maskiner från en Excel- eller CSV-fil, till exempel en
        export från Winbas, Pyramid eller en egen lista. Appen känner själv igen kolumnerna, även utan bra rubriker, och
        visar vad som händer innan något sparas.
      </p>

      {saved && (
        <section className="job-card setup-done" role="status">
          <CheckCircle2 size={28} aria-hidden="true" />
          <div>
            <h2>Klart! {resultSummary(saved)}</h2>
            {resultDetails(saved).map((line) => (
              <p key={line}>{line}</p>
            ))}
            <div className="job-actions">
              <Link className="button primary" to={DONE_LINKS[saved.entity].to}>
                {DONE_LINKS[saved.entity].label}
              </Link>
              <button type="button" onClick={() => input.current?.click()}>
                Läs in en fil till
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="job-card">
        <h2>1. Välj fil</h2>
        <label
          className={`setup-drop${dragging ? " dragging" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
        >
          <FileSpreadsheet size={32} aria-hidden="true" />
          {file && description ? (
            <span>
              <strong>{file.name}</strong>
              <span className="muted">
                {description.kind === "xlsx" ? `Excel${description.sheet ? `, bladet ${description.sheet}` : ""}` : "CSV"} ·{" "}
                {description.rows.toLocaleString("sv-SE")} rader · {description.headers.length} kolumner
              </span>
              <span className="setup-drop-action">Byt fil</span>
            </span>
          ) : (
            <span>
              <strong>{busy === "read" ? "Läser filen..." : "Välj en fil eller dra hit den"}</strong>
              <span className="muted">
                Excel (.xlsx) eller CSV, högst 5 MB. Exporten från Winbas eller Pyramid går bra som den är.
              </span>
            </span>
          )}
          <input
            ref={input}
            type="file"
            accept=".xlsx,.csv,.txt,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="Välj fil"
            onChange={(event) => void choose(event.target.files?.[0])}
          />
        </label>
        <p className="job-note setup-templates">
          Ingen fil? Ladda ner en mall, fyll i den i Excel och läs in den:{" "}
          {allowed.map((each) => (
            <a
              key={each}
              href={`data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv(each))}`}
              download={TEMPLATE_NAMES[each]}
            >
              <Download size={14} aria-hidden="true" /> {ENTITY_LABELS[each].short}
            </a>
          ))}
        </p>
        {error && (
          <p className="job-error-text" role="alert">
            {error}
          </p>
        )}
      </section>

      {description && file && (
        <section className="job-card">
          <h2>2. Vad innehåller filen?</h2>
          {allowed.length > 1 && (
            <div className="segmented" role="radiogroup" aria-label="Vad filen innehåller">
              {allowed.map((each) => (
                <label key={each} className={entity === each ? "selected" : ""}>
                  <input type="radio" name="setup-entity" checked={entity === each} onChange={() => pickEntity(each)} />
                  {ENTITY_LABELS[each].title}
                </label>
              ))}
            </div>
          )}
          {recognisedText(description, entity) && (
            <p className="job-note setup-recognised" role="status">
              <CheckCircle2 size={16} aria-hidden="true" /> {recognisedText(description, entity)}
            </p>
          )}
          <p className="job-note">{ENTITY_HINTS[entity]}</p>
          <div className="setup-mapping" role="table" aria-label="Kolumner">
            <div className="setup-mapping-head" role="row">
              <span role="columnheader">I appen</span>
              <span role="columnheader">Kolumn i filen</span>
              <span role="columnheader">Första värdet</span>
            </div>
            {SETUP_FIELDS[entity].map((field) => {
              const column = mapping[field.name] ?? "";
              return (
                <div key={field.name} className={`setup-mapping-row${column ? " chosen" : ""}`} role="row">
                  <span role="cell" className="setup-field">
                    <strong>
                      {field.label}
                      {field.required && <span className="required-mark"> *</span>}
                    </strong>
                    {field.hint && <small className="muted">{field.hint}</small>}
                    {guessedFromValues(description, entity, field.name, mapping) && (
                      <small className="setup-guessed">Gissad utifrån innehållet</small>
                    )}
                  </span>
                  <span role="cell">
                    <select
                      aria-label={field.label}
                      value={column}
                      onChange={(event) => pickColumn(field.name, event.target.value)}
                    >
                      <option value="">Används inte</option>
                      {description.headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </span>
                  <span role="cell" className="setup-example">
                    {exampleValue(description, column) || <span className="muted">–</span>}
                  </span>
                </div>
              );
            })}
          </div>
          {problems.length > 0 && (
            <ul className="setup-problems">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {description && file && (
        <section className="job-card">
          <h2>3. Kontrollera och lägg in</h2>
          {busy === "check" && <p className="muted">Kontrollerar filen...</p>}
          {!current && busy !== "check" && problems.length === 0 && (
            <button type="button" onClick={() => void check(file, entity, mapping)}>
              Kontrollera filen
            </button>
          )}
          {problems.length > 0 && <p className="muted">Välj kolumnerna ovan först.</p>}
          {current && (
            <div className="setup-result" aria-live="polite">
              <p className="setup-summary">
                <strong>{resultSummary(current)}</strong>
              </p>
              {resultDetails(current).map((line) => (
                <p key={line} className="job-note">
                  {line}
                </p>
              ))}
              {current.errors > 0 && (
                <div className="setup-errors" role="alert">
                  <p>
                    <strong>
                      {current.errors.toLocaleString("sv-SE")} {current.errors === 1 ? "rad behöver" : "rader behöver"} rättas.
                    </strong>{" "}
                    Inget sparas förrän hela filen går att läsa in. Rätta filen, eller välj en annan kolumn ovan.
                  </p>
                  <ul>
                    {current.problems.map((problem, index) => (
                      <li key={index}>{problemText(entity, problem)}</li>
                    ))}
                  </ul>
                  {current.errors > current.problems.length && (
                    <p className="muted">Och {current.errors - current.problems.length} till.</p>
                  )}
                </div>
              )}
              {current.examples.length > 0 && (
                <details className="setup-examples" open={current.errors === 0}>
                  <summary>
                    Det här ändras{current.created + current.updated > current.examples.length ? " (de första raderna)" : ""}
                  </summary>
                  <ul>
                    {current.examples.map((change) => (
                      <li key={change.row}>
                        <span className={`status-pill ${change.action === "created" ? "success" : "info"}`}>
                          {change.action === "created" ? "Ny" : "Ändras"}
                        </span>{" "}
                        <strong>{[change.key, change.name].filter(Boolean).join(" ")}</strong>
                        {change.owner && <span className="muted"> · {change.owner}</span>}
                        <small className="muted setup-change">{changeText(entity, change)}</small>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="job-actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy !== "" || current.errors > 0 || toSave === 0}
                  onClick={() => void save()}
                >
                  {busy === "save"
                    ? "Lägger in..."
                    : toSave === 0
                      ? "Inget att lägga in"
                      : `Lägg in ${toSave.toLocaleString("sv-SE")} ${toSave === 1 ? noun[0] : noun[1]}`}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default SetupImportPage;
