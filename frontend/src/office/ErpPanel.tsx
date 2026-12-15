import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { pyramidPath, pyramidSection, type PyramidSection } from "../app/navigation";
import { Download, FileUp, RefreshCw, Send } from "lucide-react";
import { workshopErrorMessage } from "../shared/messages";
import { saveFile } from "../shared/download";
import type { ApiRequest, WorkshopUser } from "../shared/types";
import { buildUserDirectory, byUserLabel, EMPTY_USER_DIRECTORY, formatDateTime, type UserDirectory } from "../shared/utils";
import { formatMoney } from "../shared/jobLogic";
import {
  ARTICLE_KEYS,
  ARTICLE_LABELS,
  MAPPING_TITLES,
  PENDING_PROBLEMS,
  XML_LABELS,
  changeText,
  fieldLabel,
  problemText,
  profileForm,
  runSummary,
  runTitle,
  settingsForm,
  settingsPayload,
  stockDiffText,
  trialMatches,
  type ErpEntity,
  type ErpProfile,
  type FileFormat,
  type IntegrationRun,
  type IntegrationRunDetail,
  type IntegrationSettings,
  type MappingKey,
  type PendingInvoices,
  type SettingsForm,
  type StockComparison,
} from "./erpLogic";
import type { Person } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
};

const BASE = "/workshop/integration";
// Changes shown under a run; the full list is in the run's details.
const CHANGES_SHOWN = 50;


async function download(apiRequest: ApiRequest, run: IntegrationRun) {
  const file = await apiRequest(`${BASE}/runs/${run.id}/file`);
  if (!(file instanceof Blob)) throw new Error("Svaret var ingen fil.");
  saveFile(file, file instanceof File && file.name ? file.name : run.file_name);
}

// Pyramid: invoice bases out, customers and parts in, and the log of every
// file. The ERP takes and gives files; their layout is set under
// "Inställningar".
function ErpPanel({ apiRequest, currentUser }: Props) {
  const section = pyramidSection(useParams().section);
  const navigate = useNavigate();
  const setSection = (next: PyramidSection) => navigate(pyramidPath(next));
  const [settings, setSettings] = useState<IntegrationSettings | null>(null);
  const [directory, setDirectory] = useState<UserDirectory>(EMPTY_USER_DIRECTORY);
  const [error, setError] = useState("");
  // Bumped after every import or export, so the lists reload.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiRequest(`${BASE}/settings`) as Promise<IntegrationSettings>,
      (apiRequest("/workshop/users") as Promise<Person[]>).catch(() => [] as Person[]),
    ]).then(
      ([loaded, users]) => {
        if (cancelled) return;
        setSettings(loaded);
        setDirectory(buildUserDirectory(users));
      },
      (err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta inställningarna för Pyramid."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);

  if (!section) return <p className="job-error">Den delen av Pyramid-fliken finns inte.</p>;
  if (!settings) return error ? <p className="job-error">{error}</p> : <p className="job-note">Hämtar...</p>;

  const changed = () => setVersion((value) => value + 1);
  return (
    <div className="erp">
      <nav className="segmented" aria-label="Pyramid">
        {(
          [
            ["export", "Fakturaunderlag"],
            ["import", "Importera"],
            ["runs", "Körningar"],
            ["settings", "Inställningar"],
          ] as [PyramidSection, string][]
        ).map(([id, label]) => (
          <Link key={id} to={pyramidPath(id)} aria-current={section === id ? "page" : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      {!settings.configured && section !== "settings" && (
        <p className="job-note warn">
          Filernas format är standardvärden tills de sparas under Inställningar. Ställ in dem efter Pyramids importformat.
        </p>
      )}
      {section === "export" && (
        <InvoiceExport apiRequest={apiRequest} version={version} onChanged={changed} onSettings={() => setSection("settings")} />
      )}
      {section === "import" && (
        <>
          <ImportForm
            apiRequest={apiRequest}
            format={settings.config.file_format}
            onChanged={changed}
          />
          <StockCompare apiRequest={apiRequest} format={settings.config.file_format} version={version} onChanged={changed} />
        </>
      )}
      {section === "runs" && (
        <RunList apiRequest={apiRequest} currentUser={currentUser} directory={directory} version={version} onChanged={changed} />
      )}
      {section === "settings" && (
        <SettingsPanel
          apiRequest={apiRequest}
          settings={settings}
          currentUser={currentUser}
          directory={directory}
          onSaved={setSettings}
        />
      )}
    </div>
  );
}

// -------------------------
// Invoice bases to Pyramid, and registers out
// -------------------------

function InvoiceExport({
  apiRequest,
  version,
  onChanged,
  onSettings,
}: {
  apiRequest: ApiRequest;
  version: number;
  onChanged: () => void;
  onSettings: () => void;
}) {
  const [pending, setPending] = useState<PendingInvoices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<IntegrationRunDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    (apiRequest(`${BASE}/invoices/pending`) as Promise<PendingInvoices>).then(
      (loaded) => {
        if (!cancelled) setPending(loaded);
      },
      (err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta orderna som väntar."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest, version]);

  async function exportFile(entity: "invoices" | ErpEntity) {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const run = (await apiRequest(`${BASE}/export/${entity}`, { method: "POST" })) as IntegrationRunDetail;
      setResult(run);
      await download(apiRequest, run);
      onChanged();
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skapa filen."));
    } finally {
      setBusy(false);
    }
  }

  const ready = pending?.orders.filter((order) => !order.problem) ?? [];
  return (
    <>
      <section className="job-card">
        <h2>Fakturaunderlag till Pyramid</h2>
        {!pending ? (
          <p className="job-note">Hämtar...</p>
        ) : !pending.export_invoices_from ? (
          <p className="job-note warn">
            Ange under{" "}
            <button type="button" className="link-button" onClick={onSettings}>
              Inställningar
            </button>{" "}
            från vilket fakturadatum order ska exporteras, så att order som redan fakturerats i Pyramid inte kommer med.
          </p>
        ) : (
          <>
            <p className="job-note">
              Fakturerade order från och med {pending.export_invoices_from} som inte har exporterats. Varje order
              exporteras en gång; filen sparas under Körningar.
            </p>
            {pending.orders.length === 0 ? (
              <p className="job-note">Inga order väntar.</p>
            ) : (
              <ul className="erp-list">
                {pending.orders.map((order) => (
                  <li key={order.work_order_id} className={order.problem ? "warn" : ""}>
                    <strong>{order.order_number}</strong>
                    <span>{order.customer_name ?? "Ingen kund"}</span>
                    <span className="job-muted">{order.customer_number ? `Kundnr ${order.customer_number}` : ""}</span>
                    <span>{formatMoney(order.total_amount)}</span>
                    {order.problem && <span className="erp-problem">{PENDING_PROBLEMS[order.problem]}</span>}
                  </li>
                ))}
              </ul>
            )}
            <div className="job-actions">
              <button type="button" className="button primary" disabled={busy || ready.length === 0} onClick={() => void exportFile("invoices")}>
                <Send size={18} /> Skapa fil med {ready.length} order
              </button>
            </div>
          </>
        )}
      </section>

      <section className="job-card">
        <h2>Register till Pyramid</h2>
        <p className="job-note">Alla aktiva kunder eller alla artiklar som en fil för Pyramid.</p>
        <div className="job-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => void exportFile("customers")}>
            <Download size={18} /> Kunder
          </button>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void exportFile("parts")}>
            <Download size={18} /> Artiklar
          </button>
        </div>
      </section>

      {error && <p className="job-error">{error}</p>}
      {result && (
        <p className="job-success" role="status">
          {runTitle(result)}: {runSummary(result)} Filen {result.file_name} är nedladdad.
        </p>
      )}
    </>
  );
}

// -------------------------
// Import from Pyramid
// -------------------------

function ImportForm({
  apiRequest,
  format,
  onChanged,
}: {
  apiRequest: ApiRequest;
  format: FileFormat;
  onChanged: () => void;
}) {
  const [entity, setEntity] = useState<ErpEntity>("customers");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [run, setRun] = useState<IntegrationRunDetail | null>(null);
  // The input is replaced to clear it after an import.
  const [inputKey, setInputKey] = useState(0);

  async function send(dryRun: boolean) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("dry_run", dryRun ? "true" : "false");
      const result = (await apiRequest(`${BASE}/import/${entity}`, { method: "POST", body: form })) as IntegrationRunDetail;
      setRun(result);
      onChanged();
      if (!dryRun && result.status === "succeeded") {
        setFile(null);
        setInputKey((value) => value + 1);
      }
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte läsa filen."));
    } finally {
      setBusy(false);
    }
  }

  const tried = trialMatches(run, entity, file);
  return (
    <section className="job-card job-form">
      <h2>Importera från Pyramid</h2>
      <p className="job-note">
        Kunder hittas på kundnummer (en kund utan nummer med samma namn kopplas), artiklar på artikelnummer eller alias.
        Nya läggs till. Tomma celler ändrar ingenting. Provkör först: med ett enda fel i filen sparas ingenting.
      </p>
      <div className="segmented" role="radiogroup" aria-label="Vad filen innehåller">
        {(
          [
            ["customers", "Kunder"],
            ["parts", "Artiklar"],
          ] as [ErpEntity, string][]
        ).map(([id, label]) => (
          <label key={id} className={entity === id ? "selected" : ""}>
            <input
              type="radio"
              name="erp-entity"
              checked={entity === id}
              onChange={() => {
                setEntity(id);
                setRun(null);
              }}
            />
            {label}
          </label>
        ))}
      </div>
      <label className="job-field">
        <span>Fil från Pyramid ({format === "csv" ? "CSV" : "XML"} enligt Inställningar, högst 5 MB)</span>
        <input
          key={inputKey}
          type="file"
          accept={format === "csv" ? ".csv,.txt,text/csv,text/plain" : ".xml,application/xml,text/xml"}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setRun(null);
          }}
        />
      </label>
      <div className="job-actions">
        <button type="button" className="button secondary" disabled={busy || !file} onClick={() => void send(true)}>
          <FileUp size={18} /> Provkör
        </button>
        <button type="button" className="button primary" disabled={busy || !tried} onClick={() => void send(false)}>
          Importera
        </button>
      </div>
      {file && !tried && <p className="job-note">Importera blir möjligt när en provkörning av filen gått igenom.</p>}
      {error && <p className="job-error">{error}</p>}
      {run && <RunResult run={run} />}
    </section>
  );
}

function RunResult({ run }: { run: IntegrationRunDetail }) {
  const entity = run.entity;
  return (
    <div className={`erp-result ${run.status}`} role="status">
      <strong>
        {runTitle(run)}: {runSummary(run)}
      </strong>
      {run.errors.length > 0 && (
        <ul className="erp-problems">
          {run.errors.map((problem, index) => (
            <li key={index}>{problemText(problem, entity)}</li>
          ))}
        </ul>
      )}
      {run.changes.length > 0 && (
        <ul className="erp-changes">
          {run.changes.slice(0, CHANGES_SHOWN).map((change, index) => (
            <li key={index}>{changeText(change, entity)}</li>
          ))}
          {run.changes.length > CHANGES_SHOWN && <li className="job-muted">och {run.changes.length - CHANGES_SHOWN} till.</li>}
        </ul>
      )}
      {run.order_numbers.length > 0 && <p className="job-note">Order: {run.order_numbers.join(", ")}</p>}
    </div>
  );
}

// -------------------------
// The log of runs
// -------------------------

function RunList({
  apiRequest,
  currentUser,
  directory,
  version,
  onChanged,
}: {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  version: number;
  onChanged: () => void;
}) {
  const [runs, setRuns] = useState<IntegrationRun[] | null>(null);
  const [open, setOpen] = useState<IntegrationRunDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (apiRequest(`${BASE}/runs?limit=100`) as Promise<IntegrationRun[]>).then(
      (loaded) => {
        if (!cancelled) setRuns(loaded);
      },
      (err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta körningarna."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest, version]);

  async function act(run: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (err) {
      setError(workshopErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (!runs) return error ? <p className="job-error">{error}</p> : <p className="job-note">Hämtar...</p>;
  return (
    <section className="job-card">
      <div className="job-row spread">
        <h2>Körningar</h2>
        <button type="button" className="button ghost" aria-label="Uppdatera" onClick={onChanged}>
          <RefreshCw size={18} />
        </button>
      </div>
      {error && <p className="job-error">{error}</p>}
      {runs.length === 0 ? (
        <p className="job-note">Inga importer eller exporter än.</p>
      ) : (
        <ul className="erp-runs">
          {runs.map((run) => (
            <li key={run.id} className={run.status}>
              <div className="job-row spread top">
                <div className="registry-main">
                  <strong>{runTitle(run)}</strong>
                  <span>{runSummary(run)}</span>
                  <span className="job-muted">
                    {formatDateTime(run.created_at)} {byUserLabel(run.created_by, currentUser, directory)} · {run.file_name} ·{" "}
                    {run.file_format.toUpperCase()}
                  </span>
                </div>
                <span className="job-row wrap">
                  <button
                    type="button"
                    className="button ghost"
                    disabled={busy}
                    aria-expanded={open?.id === run.id}
                    onClick={() =>
                      open?.id === run.id
                        ? setOpen(null)
                        : void act(async () => setOpen((await apiRequest(`${BASE}/runs/${run.id}`)) as IntegrationRunDetail), "Kunde inte hämta körningen.")
                    }
                  >
                    {open?.id === run.id ? "Dölj" : "Visa"}
                  </button>
                  {run.has_file && (
                    <button
                      type="button"
                      className="button secondary"
                      disabled={busy}
                      onClick={() => void act(() => download(apiRequest, run), "Kunde inte hämta filen.")}
                    >
                      <Download size={16} /> Fil
                    </button>
                  )}
                  {run.has_file && run.entity === "invoices" && (
                    <button
                      type="button"
                      className="button ghost"
                      disabled={busy}
                      title="En ny fil för samma order, med dagens inställningar"
                      onClick={() =>
                        void act(async () => {
                          const again = (await apiRequest(`${BASE}/runs/${run.id}/repeat`, { method: "POST" })) as IntegrationRunDetail;
                          await download(apiRequest, again);
                          setOpen(again);
                          onChanged();
                        }, "Kunde inte göra om filen.")
                      }
                    >
                      Gör om filen
                    </button>
                  )}
                </span>
              </div>
              {open?.id === run.id && <RunResult run={open} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// -------------------------
// Settings
// -------------------------

const MAPPINGS: MappingKey[] = ["customers", "parts", "stock", "invoice_orders", "invoice_lines"];

function SettingsPanel({
  apiRequest,
  settings,
  currentUser,
  directory,
  onSaved,
}: {
  apiRequest: ApiRequest;
  settings: IntegrationSettings;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  onSaved: (settings: IntegrationSettings) => void;
}) {
  const [form, setForm] = useState<SettingsForm>(() => settingsForm(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const parsed = settingsPayload(form, settings.fields);
  const problem = "problem" in parsed ? parsed.problem : "";
  const changed = JSON.stringify(form) !== JSON.stringify(settingsForm(settings)) || !settings.configured;
  const csv = form.file_format === "csv";

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => setForm({ ...form, [key]: value });
  const setColumn = (mapping: MappingKey, field: string, value: string) =>
    setForm({ ...form, columns: { ...form.columns, [mapping]: { ...form.columns[mapping], [field]: value } } });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!("body" in parsed) || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = (await apiRequest(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(parsed.body) })) as IntegrationSettings;
      onSaved(saved);
      setForm(settingsForm(saved));
      setNotice("Inställningarna är sparade. Ändringen finns i ändringsloggen.");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara inställningarna."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="job-card job-form erp-settings" onSubmit={(event) => void submit(event)}>
      <h2>Filer till och från affärssystemet</h2>
      <ProfilePicker apiRequest={apiRequest} onPick={(profile) => {
        setForm(profileForm(profile, settings));
        setNotice(`${profile.label} är ifyllt. ${profile.note} Spara när det stämmer.`);
      }} />
      <p className="job-note">
        Ställ in filerna som Pyramids import och export vill ha dem. Fält utan kolumn finns inte i filen.
        {csv && !form.has_header ? " Utan rubrikrad anges kolumnens nummer, 1 för den första." : ""}
      </p>
      <div className="job-row wrap">
        <label className="job-field">
          <span>Format</span>
          <select value={form.file_format} onChange={(event) => set("file_format", event.target.value as SettingsForm["file_format"])}>
            <option value="csv">CSV (textfil med kolumner)</option>
            <option value="xml">XML</option>
          </select>
        </label>
        <label className="job-field">
          <span>Teckenkodning</span>
          <select value={form.encoding} onChange={(event) => set("encoding", event.target.value as SettingsForm["encoding"])}>
            <option value="windows-1252">Windows-1252 (ANSI)</option>
            <option value="iso-8859-1">ISO-8859-1</option>
            <option value="utf-8">UTF-8</option>
          </select>
        </label>
        {csv && (
          <label className="job-field">
            <span>Avgränsare</span>
            <select value={form.delimiter} onChange={(event) => set("delimiter", event.target.value as SettingsForm["delimiter"])}>
              <option value=";">Semikolon ;</option>
              <option value=",">Komma ,</option>
              <option value="tab">Tabb</option>
              <option value="|">Lodstreck |</option>
            </select>
          </label>
        )}
        <label className="job-field">
          <span>Decimaltecken</span>
          <select
            value={form.decimal_separator}
            onChange={(event) => set("decimal_separator", event.target.value as SettingsForm["decimal_separator"])}
          >
            <option value=",">Komma (12,50)</option>
            <option value=".">Punkt (12.50)</option>
          </select>
        </label>
        <label className="job-field">
          <span>Datum</span>
          <select value={form.date_format} onChange={(event) => set("date_format", event.target.value as SettingsForm["date_format"])}>
            <option value="YYYY-MM-DD">2026-12-07</option>
            <option value="YYYYMMDD">20261207</option>
          </select>
        </label>
      </div>
      {csv && (
        <label className="job-check">
          <input type="checkbox" checked={form.has_header} onChange={(event) => set("has_header", event.target.checked)} />
          Första raden är rubriker
        </label>
      )}
      <div className="job-row wrap">
        <label className="job-field grow">
          <span>Exportera fakturerade order från och med</span>
          <input type="date" value={form.export_invoices_from} onChange={(event) => set("export_invoices_from", event.target.value)} />
          <small className="job-muted">Order fakturerade tidigare kommer aldrig med i en fil.</small>
        </label>
        <label className="job-field grow">
          <span>Enheter med decimaler för nya artiklar</span>
          <input value={form.decimal_units} onChange={(event) => set("decimal_units", event.target.value)} placeholder="l, m, kg" />
        </label>
      </div>

      {MAPPINGS.map((mapping) => (
        <fieldset key={mapping} className="erp-mapping">
          <legend>{MAPPING_TITLES[mapping]}</legend>
          {(settings.fields[mapping] ?? []).map((field) => (
            <label key={field.name} className="job-field">
              <span>
                {fieldLabel(mapping, field.name)}
                {field.key || field.required ? " *" : ""}
              </span>
              <input
                value={form.columns[mapping]?.[field.name] ?? ""}
                maxLength={100}
                inputMode={csv && !form.has_header ? "numeric" : undefined}
                placeholder={field.key || field.required ? "" : "Finns inte i filen"}
                onChange={(event) => setColumn(mapping, field.name, event.target.value)}
              />
            </label>
          ))}
        </fieldset>
      ))}

      <fieldset className="erp-mapping">
        <legend>Pyramids artikelnummer för raderna som inte är artiklar</legend>
        {ARTICLE_KEYS.map((key) => (
          <label key={key} className="job-field">
            <span>{ARTICLE_LABELS[key]}</span>
            <input
              value={form.articles[key]}
              maxLength={100}
              onChange={(event) => setForm({ ...form, articles: { ...form.articles, [key]: event.target.value } })}
            />
          </label>
        ))}
      </fieldset>

      {!csv && (
        <fieldset className="erp-mapping">
          <legend>XML-element</legend>
          {(Object.keys(XML_LABELS) as (keyof typeof XML_LABELS)[]).map((key) => (
            <label key={key} className="job-field">
              <span>{XML_LABELS[key]}</span>
              <input
                value={form.xml[key]}
                maxLength={100}
                onChange={(event) => setForm({ ...form, xml: { ...form.xml, [key]: event.target.value } })}
              />
            </label>
          ))}
        </fieldset>
      )}

      {settings.updated_at && (
        <p className="job-note">
          Senast ändrade {formatDateTime(settings.updated_at)}
          {settings.updated_by ? ` av ${byUserLabel(settings.updated_by, currentUser, directory)}` : ""}.
        </p>
      )}
      {problem && <p className="job-note warn">{problem}</p>}
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      <button type="submit" className="button primary" disabled={busy || !changed || problem !== ""}>
        Spara inställningar
      </button>
    </form>
  );
}

// -------------------------
// Profiles and the stock comparison
// -------------------------

function ProfilePicker({ apiRequest, onPick }: { apiRequest: ApiRequest; onPick: (profile: ErpProfile) => void }) {
  const [profiles, setProfiles] = useState<ErpProfile[]>([]);
  useEffect(() => {
    let cancelled = false;
    (apiRequest(`${BASE}/profiles`) as Promise<ErpProfile[]>).then(
      (loaded) => {
        if (!cancelled) setProfiles(loaded);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);
  if (!profiles.length) return null;
  return (
    <div className="erp-profiles">
      <span className="job-muted">Utgå från:</span>
      {profiles.map((profile) => (
        <button key={profile.key} type="button" className="button secondary" onClick={() => onPick(profile)}>
          {profile.label}
        </button>
      ))}
    </div>
  );
}

function StockCompare({
  apiRequest,
  format,
  version,
  onChanged,
}: {
  apiRequest: ApiRequest;
  format: FileFormat;
  version: number;
  onChanged: () => void;
}) {
  const [comparison, setComparison] = useState<StockComparison | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [run, setRun] = useState<IntegrationRunDetail | null>(null);
  const [inputKey, setInputKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (apiRequest(`${BASE}/stock-comparison`) as Promise<StockComparison>).then(
      (loaded) => {
        if (!cancelled) setComparison(loaded);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest, version]);

  async function send() {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const result = (await apiRequest(`${BASE}/import-stock`, { method: "POST", body: form })) as IntegrationRunDetail;
      setRun(result);
      if (result.status === "succeeded") {
        setFile(null);
        setInputKey((value) => value + 1);
      }
      onChanged();
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte läsa saldofilen."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="job-card job-form">
      <h2>Jämför lagersaldon med affärssystemet</h2>
      <p className="job-note">
        Läs in en saldolista från Pyramid eller Winbas (artikelnummer och saldo). Fältkolls saldon ändras aldrig av filen:
        den visar bara var siffrorna skiljer sig, så att ni kan räkna om eller rätta i rätt system.
      </p>
      <label className="job-field">
        <span>Saldofil ({format === "csv" ? "CSV" : "XML"}, kolumner enligt Inställningar → Lagersaldon)</span>
        <input
          key={inputKey}
          type="file"
          accept={format === "csv" ? ".csv,.txt,text/csv,text/plain" : ".xml,application/xml,text/xml"}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setRun(null);
          }}
        />
      </label>
      <div className="job-actions">
        <button type="button" className="button primary" disabled={busy || !file} onClick={() => void send()}>
          <FileUp size={18} /> Läs in och jämför
        </button>
      </div>
      {error && <p className="job-error">{error}</p>}
      {run && run.status === "failed" && <RunResult run={run} />}
      {comparison?.run_id && (
        <>
          <p className="job-note">
            Jämfört med {comparison.file_name}, inläst {comparison.read_at ? formatDateTime(comparison.read_at) : ""}:{" "}
            {comparison.articles} artiklar
            {comparison.unknown > 0 ? `, varav ${comparison.unknown} som inte finns i Fältkoll` : ""}.
          </p>
          {comparison.diffs.length === 0 ? (
            <p className="job-success" role="status">Alla saldon stämmer med affärssystemet.</p>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Artikel</th>
                    <th>Fältkoll</th>
                    <th>Affärssystemet</th>
                    <th>Skillnad</th>
                    {comparison.diffs.some((diff) => diff.value !== null) && <th>Värde</th>}
                  </tr>
                </thead>
                <tbody>
                  {comparison.diffs.map((diff) => (
                    <tr key={diff.part_id}>
                      <td>
                        <Link to={`/lager/artiklar?artikel=${diff.part_id}`}>
                          <strong>{diff.article_number}</strong> {diff.name}
                        </Link>
                      </td>
                      <td>{diff.ours.toLocaleString("sv-SE")}</td>
                      <td>{diff.theirs.toLocaleString("sv-SE")}</td>
                      <td>{stockDiffText(diff)}</td>
                      {diff.value !== null && <td>{formatMoney(diff.value)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default ErpPanel;
