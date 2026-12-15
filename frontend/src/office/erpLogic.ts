// Pure helpers for the Pyramid integration (backend/app/workshop/
// integration), tested in tests/erp.test.ts: the settings form, the texts
// for errors, runs and orders waiting for export.

export type ErpEntity = "customers" | "parts";
export type MappingKey = "customers" | "parts" | "stock" | "invoice_orders" | "invoice_lines";

export type FieldInfo = { name: string; kind: string; key: boolean; required: boolean };
export type ColumnMap = { field: string; column: string };
export type EntityMapping = { columns: ColumnMap[]; xml_root: string; xml_record: string };
export type InvoiceMapping = {
  order_columns: ColumnMap[];
  line_columns: ColumnMap[];
  xml_root: string;
  xml_order: string;
  xml_lines: string;
  xml_line: string;
  labor_article: string;
  travel_article: string;
  callout_article: string;
  mileage_article: string;
};

export type FileFormat = "csv" | "xml";
export type Encoding = "utf-8" | "windows-1252" | "iso-8859-1";
export type Delimiter = ";" | "," | "tab" | "|";
export type DateFormat = "YYYY-MM-DD" | "YYYYMMDD";

export type IntegrationConfig = {
  file_format: FileFormat;
  encoding: Encoding;
  delimiter: Delimiter;
  decimal_separator: "," | ".";
  date_format: DateFormat;
  has_header: boolean;
  decimal_units: string[];
  customers: EntityMapping;
  parts: EntityMapping;
  // The ERP's stock balances, read only to compare with Fältkoll's.
  stock?: EntityMapping;
  invoices: InvoiceMapping;
};

export type IntegrationSettings = {
  configured: boolean;
  system: string;
  config: IntegrationConfig;
  export_invoices_from: string | null;
  updated_at: string | null;
  updated_by: string | null;
  fields: Record<MappingKey, FieldInfo[]>;
};

export type RunProblem = {
  code: string;
  row?: number;
  field?: string;
  column?: string;
  value?: string;
};

export type RunChange = {
  row?: number;
  action: string;
  key: string;
  name?: string | null;
  fields?: Record<string, { from: unknown; to: unknown }>;
  customer_number?: string;
  total_amount?: string;
};

export type IntegrationRun = {
  id: string;
  system: string;
  direction: "import" | "export";
  entity: "customers" | "parts" | "invoices";
  file_format: FileFormat;
  dry_run: boolean;
  status: "succeeded" | "failed";
  file_name: string;
  file_size: number;
  summary: Record<string, number | string>;
  has_file: boolean;
  repeat_of: string | null;
  created_by: string;
  created_at: string;
};

export type IntegrationRunDetail = IntegrationRun & {
  file_sha256: string;
  errors: RunProblem[];
  changes: RunChange[];
  order_numbers: string[];
};

export type PendingInvoice = {
  work_order_id: string;
  order_number: string;
  invoiced_at: string;
  customer_name: string | null;
  customer_number: string | null;
  total_amount: string;
  problem: "no_customer" | "no_customer_number" | null;
};

export type PendingInvoices = { export_invoices_from: string | null; orders: PendingInvoice[] };

export const MAPPING_TITLES: Record<MappingKey, string> = {
  customers: "Kunder",
  parts: "Artiklar",
  stock: "Lagersaldon (bara jämförelse)",
  invoice_orders: "Fakturaunderlag: order",
  invoice_lines: "Fakturaunderlag: rader",
};

export const FIELD_LABELS: Record<MappingKey, Record<string, string>> = {
  customers: {
    customer_number: "Kundnummer",
    name: "Namn",
    org_number: "Organisationsnummer",
    address: "Adress",
    phone: "Telefon",
    email: "E-post",
    hourly_rate: "Timpris",
    parts_discount_percent: "Rabatt på artiklar (%)",
    terms: "Villkor",
  },
  parts: {
    article_number: "Artikelnummer",
    name: "Benämning",
    description: "Beskrivning",
    unit: "Enhet",
    unit_price: "Försäljningspris",
    purchase_price: "Inköpspris",
  },
  stock: {
    article_number: "Artikelnummer",
    quantity: "Saldo",
  },
  invoice_orders: {
    order_number: "Ordernummer",
    customer_number: "Kundnummer",
    invoice_date: "Fakturadatum",
    completed_date: "Klardatum",
    work_from_date: "Första arbetsdag",
    work_to_date: "Sista arbetsdag",
    customer_name: "Kundnamn",
    org_number: "Organisationsnummer",
    address: "Adress",
    email: "E-post",
    terms: "Villkor",
    customer_reference: "Er referens",
    machine: "Maskin",
    machine_number: "Maskinnummer",
    registration_number: "Registreringsnummer",
    order_text: "Beställning",
    work_text: "Utfört arbete",
    technicians: "Tekniker",
    net_amount: "Summa exkl. moms",
    vat_percent: "Moms (%)",
    vat_amount: "Moms",
    total_amount: "Att betala",
  },
  invoice_lines: {
    line_number: "Radnummer",
    line_type: "Radtyp (Arbete, Resor, Material)",
    article_number: "Artikelnummer",
    description: "Benämning",
    quantity: "Antal",
    unit: "Enhet",
    unit_price: "À-pris",
    discount_percent: "Rabatt (%)",
    amount: "Belopp",
  },
};

/** A field's Swedish name. Invoice files have two lists of fields; the
 * order's are tried first. */
export function fieldLabel(mapping: MappingKey | "invoices", field: string | undefined): string {
  if (!field) return "";
  if (mapping === "invoices") return FIELD_LABELS.invoice_orders[field] ?? FIELD_LABELS.invoice_lines[field] ?? field;
  return FIELD_LABELS[mapping][field] ?? field;
}

// -------------------------
// The settings form
// -------------------------

const XML_KEYS = [
  "customers_root",
  "customers_record",
  "parts_root",
  "parts_record",
  "stock_root",
  "stock_record",
  "invoices_root",
  "invoices_order",
  "invoices_lines",
  "invoices_line",
] as const;
type XmlKey = (typeof XML_KEYS)[number];

export const XML_LABELS: Record<XmlKey, string> = {
  customers_root: "Kunder: rotelement",
  customers_record: "Kunder: en kund",
  parts_root: "Artiklar: rotelement",
  parts_record: "Artiklar: en artikel",
  stock_root: "Lagersaldon: rotelement",
  stock_record: "Lagersaldon: ett saldo",
  invoices_root: "Fakturaunderlag: rotelement",
  invoices_order: "Fakturaunderlag: en order",
  invoices_lines: "Fakturaunderlag: radlistan",
  invoices_line: "Fakturaunderlag: en rad",
};

export const ARTICLE_KEYS = ["labor_article", "travel_article", "callout_article", "mileage_article"] as const;
type ArticleKey = (typeof ARTICLE_KEYS)[number];

export const ARTICLE_LABELS: Record<ArticleKey, string> = {
  labor_article: "Arbetstid",
  travel_article: "Restid",
  callout_article: "Framkörning",
  mileage_article: "Milersättning",
};

export type SettingsForm = {
  file_format: FileFormat;
  encoding: Encoding;
  delimiter: Delimiter;
  decimal_separator: "," | ".";
  date_format: DateFormat;
  has_header: boolean;
  decimal_units: string;
  export_invoices_from: string;
  // Field -> column or element; empty is not in the file.
  columns: Record<MappingKey, Record<string, string>>;
  xml: Record<XmlKey, string>;
  articles: Record<ArticleKey, string>;
};

const MAPPING_KEYS: MappingKey[] = ["customers", "parts", "stock", "invoice_orders", "invoice_lines"];

// What the backend uses when settings were saved before stock balances
// existed (app/workshop/integration/settings.py default_stock_mapping).
const DEFAULT_STOCK: EntityMapping = {
  columns: [
    { field: "article_number", column: "Artikelnr" },
    { field: "quantity", column: "Saldo" },
  ],
  xml_root: "Saldon",
  xml_record: "Saldo",
};

function mappingColumns(config: IntegrationConfig, key: MappingKey): ColumnMap[] {
  if (key === "customers") return config.customers.columns;
  if (key === "parts") return config.parts.columns;
  if (key === "stock") return (config.stock ?? DEFAULT_STOCK).columns;
  return key === "invoice_orders" ? config.invoices.order_columns : config.invoices.line_columns;
}

export function settingsForm(settings: IntegrationSettings): SettingsForm {
  const { config } = settings;
  const columns = {} as Record<MappingKey, Record<string, string>>;
  for (const key of MAPPING_KEYS) {
    const mapped = new Map(mappingColumns(config, key).map((item) => [item.field, item.column]));
    columns[key] = Object.fromEntries((settings.fields[key] ?? []).map((field) => [field.name, mapped.get(field.name) ?? ""]));
  }
  return {
    file_format: config.file_format,
    encoding: config.encoding,
    delimiter: config.delimiter,
    decimal_separator: config.decimal_separator,
    date_format: config.date_format,
    has_header: config.has_header,
    decimal_units: config.decimal_units.join(", "),
    export_invoices_from: settings.export_invoices_from ?? "",
    columns,
    xml: {
      customers_root: config.customers.xml_root,
      customers_record: config.customers.xml_record,
      parts_root: config.parts.xml_root,
      parts_record: config.parts.xml_record,
      stock_root: (config.stock ?? DEFAULT_STOCK).xml_root,
      stock_record: (config.stock ?? DEFAULT_STOCK).xml_record,
      invoices_root: config.invoices.xml_root,
      invoices_order: config.invoices.xml_order,
      invoices_lines: config.invoices.xml_lines,
      invoices_line: config.invoices.xml_line,
    },
    articles: {
      labor_article: config.invoices.labor_article,
      travel_article: config.invoices.travel_article,
      callout_article: config.invoices.callout_article,
      mileage_article: config.invoices.mileage_article,
    },
  };
}

// The backend's rule for an XML name (app/workshop/integration/settings.py).
const XML_NAME = /^[\p{L}_][\p{L}\p{N}_.-]*$/u;
const DELIMITER_CHARACTER: Record<Delimiter, string> = { ";": ";", ",": ",", tab: "\t", "|": "|" };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validXmlName(name: string): boolean {
  return XML_NAME.test(name) && !name.toLowerCase().startsWith("xml");
}

/** The body for PUT /workshop/integration/settings, or the first problem
 * in Swedish. Mapped fields keep the order the backend lists them in. */
export function settingsPayload(
  form: SettingsForm,
  fields: Record<MappingKey, FieldInfo[]>,
): { body: { config: IntegrationConfig; export_invoices_from: string | null } } | { problem: string } {
  const mapped = {} as Record<MappingKey, ColumnMap[]>;
  for (const key of MAPPING_KEYS) {
    const list: ColumnMap[] = [];
    const seen = new Set<string>();
    for (const field of fields[key] ?? []) {
      const column = (form.columns[key]?.[field.name] ?? "").trim();
      const label = `${MAPPING_TITLES[key]}, ${fieldLabel(key, field.name)}`;
      if (!column) {
        if (field.key || field.required) return { problem: `${label}: måste finnas i filen.` };
        continue;
      }
      if (column.length > 100) return { problem: `${label}: högst 100 tecken.` };
      if (seen.has(column.toUpperCase())) return { problem: `${MAPPING_TITLES[key]}: kolumnen ${column} används två gånger.` };
      seen.add(column.toUpperCase());
      if (form.file_format === "csv" && !form.has_header) {
        const position = Number(column);
        if (!/^\d+$/.test(column) || position < 1 || position > 200) {
          return { problem: `${label}: utan rubrikrad anges kolumnens nummer, 1 till 200.` };
        }
      }
      if (form.file_format === "csv" && form.has_header && /["\r\n]/.test(column)) {
        return { problem: `${label}: citattecken och radbrytningar går inte i ett kolumnnamn.` };
      }
      if (form.file_format === "csv" && form.has_header && column.includes(DELIMITER_CHARACTER[form.delimiter])) {
        return { problem: `${label}: kolumnnamnet innehåller avgränsaren.` };
      }
      if (form.file_format === "xml" && !validXmlName(column)) {
        return { problem: `${label}: ${column} är inget giltigt XML-elementnamn.` };
      }
      list.push({ field: field.name, column });
    }
    mapped[key] = list;
  }
  if (form.file_format === "csv") {
    const seen = new Set<string>();
    for (const item of [...mapped.invoice_orders, ...mapped.invoice_lines]) {
      const column = item.column.toUpperCase();
      if (seen.has(column)) return { problem: `Fakturaunderlag: kolumnen ${item.column} används både för ordern och raderna.` };
      seen.add(column);
    }
  }
  const xml = {} as Record<XmlKey, string>;
  for (const key of XML_KEYS) {
    const name = form.xml[key].trim();
    if (!name) return { problem: `${XML_LABELS[key]}: måste anges.` };
    if (!validXmlName(name)) return { problem: `${XML_LABELS[key]}: ${name} är inget giltigt XML-elementnamn.` };
    xml[key] = name;
  }
  const articles = {} as Record<ArticleKey, string>;
  for (const key of ARTICLE_KEYS) {
    const code = form.articles[key].trim();
    if (!code) return { problem: `Artikelnummer för ${ARTICLE_LABELS[key].toLowerCase()}: måste anges.` };
    if (code.length > 100) return { problem: `Artikelnummer för ${ARTICLE_LABELS[key].toLowerCase()}: högst 100 tecken.` };
    articles[key] = code;
  }
  const units = form.decimal_units
    .split(",")
    .map((unit) => unit.trim())
    .filter(Boolean);
  if (units.some((unit) => unit.length > 10)) return { problem: "En enhet med decimaler får ha högst 10 tecken." };
  if (units.length > 20) return { problem: "Högst 20 enheter med decimaler." };
  const start = form.export_invoices_from.trim();
  if (start && !ISO_DATE.test(start)) return { problem: "Datumet för export av fakturaunderlag ser inte rätt ut." };
  return {
    body: {
      config: {
        file_format: form.file_format,
        encoding: form.encoding,
        delimiter: form.delimiter,
        decimal_separator: form.decimal_separator,
        date_format: form.date_format,
        has_header: form.has_header,
        decimal_units: units,
        customers: { columns: mapped.customers, xml_root: xml.customers_root, xml_record: xml.customers_record },
        parts: { columns: mapped.parts, xml_root: xml.parts_root, xml_record: xml.parts_record },
        ...(fields.stock ? { stock: { columns: mapped.stock, xml_root: xml.stock_root, xml_record: xml.stock_record } } : {}),
        invoices: {
          order_columns: mapped.invoice_orders,
          line_columns: mapped.invoice_lines,
          xml_root: xml.invoices_root,
          xml_order: xml.invoices_order,
          xml_lines: xml.invoices_lines,
          xml_line: xml.invoices_line,
          ...articles,
        },
      },
      export_invoices_from: start || null,
    },
  };
}

// -------------------------
// Errors, runs and waiting orders
// -------------------------

const ROW_PROBLEMS: Record<string, string> = {
  required: "saknar värde",
  required_for_new: "behövs för en ny artikel",
  invalid_number: "är inget tal",
  too_many_decimals: "har fler decimaler än öre",
  negative: "får inte vara negativt",
  too_large: "är för stort",
  over_100_percent: "är över 100 %",
  too_long: "är för långt",
  invalid_email: "är ingen giltig e-postadress",
  duplicate_key: "finns redan längre upp i filen",
  number_is_barcode: "är redan en streckkod på en annan artikel",
  invalid_article_number: "innehåller tecken som inte får finnas i ett artikelnummer",
  duplicate_element: "finns två gånger i samma post",
};

/** One error of a run in Swedish: "Rad 4, Timpris (kolumn Timpris): är
 * inget tal: 12.50". */
export function problemText(problem: RunProblem, entity: ErpEntity | "invoices"): string {
  const value = problem.value ?? "";
  switch (problem.code) {
    case "missing_column":
      return (
        `Kolumnen ${problem.column ?? ""} saknas i filen (${fieldLabel(entity, problem.field)}). ` +
        "Rätta namnet under Inställningar, eller töm fältet där om Pyramids fil inte har kolumnen."
      );
    case "duplicate_column":
      return `Kolumnen ${problem.column ?? ""} finns två gånger i rubrikraden.`;
    case "empty_file":
      return "Filen har inga rader att läsa.";
    case "invalid_encoding":
      return `Filen kan inte läsas som ${value}. Välj rätt teckenkodning under Inställningar.`;
    case "invalid_csv":
      return `Filen är ingen giltig CSV-fil${problem.row ? ` (rad ${problem.row})` : ""}. Kontrollera citattecknen.`;
    case "too_many_rows":
      return `Filen har fler än ${value} rader. Dela upp den.`;
    case "forbidden_xml":
      return "XML-filen innehåller en DTD eller entiteter, vilket inte tas emot av säkerhetsskäl.";
    case "invalid_xml":
      return `Filen är ingen giltig XML${problem.row ? ` (rad ${problem.row})` : ""}.`;
    case "wrong_root":
      return `XML-filen börjar med <${value}>, men inställningarna säger <${problem.column ?? ""}>.`;
    case "changed_during_import":
      return "Uppgifterna ändrades medan importen pågick. Inget sparades; försök igen.";
    case "no_customer":
      return `Order ${value} har ingen kund.`;
    case "no_customer_number":
      return `Kunden på order ${value} saknar kundnummer.`;
    default: {
      const where = problem.row ? `Rad ${problem.row}` : "Filen";
      const field = problem.field ? `, ${fieldLabel(entity, problem.field)}` : "";
      const column = problem.column ? ` (${problem.column})` : "";
      const message = ROW_PROBLEMS[problem.code] ?? problem.code;
      return `${where}${field}${column}: ${message}${value ? `: ${value}` : ""}.`;
    }
  }
}

export const PENDING_PROBLEMS: Record<NonNullable<PendingInvoice["problem"]>, string> = {
  no_customer: "Ordern har ingen kund",
  no_customer_number: "Kunden saknar kundnummer",
};

const ENTITY_TEXT: Record<IntegrationRun["entity"], string> = {
  customers: "kunder",
  parts: "artiklar",
  invoices: "fakturaunderlag",
};

export function runTitle(run: IntegrationRun): string {
  if (run.direction === "import") return `Import av ${ENTITY_TEXT[run.entity]}${run.dry_run ? " (provkörning)" : ""}`;
  return `${run.repeat_of ? "Ny fil för" : "Export av"} ${ENTITY_TEXT[run.entity]}`;
}

function count(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function plural(value: unknown, one: string, many: string): string {
  const number = count(value);
  return `${number} ${number === 1 ? one : many}`;
}

function kronor(value: unknown): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return "–";
  return `${number.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr`;
}

/** What a run did, in one line. */
export function runSummary(run: IntegrationRun): string {
  const s = run.summary;
  if (run.status === "failed") {
    const rows = run.direction === "import" && count(s.rows) > 0 ? ` i ${plural(s.rows, "rad", "rader")}` : "";
    return `Inget sparades: ${plural(s.errors, "fel", "fel")}${rows}.`;
  }
  if (run.direction === "import") {
    const verb = run.dry_run ? "skulle bli" : "blev";
    return (
      `${plural(s.rows, "rad", "rader")}: ${verb} ${plural(s.created, "ny", "nya")}, ${plural(s.updated, "ändrad", "ändrade")}, ` +
      `${plural(s.linked, "kopplad", "kopplade")} och ${plural(s.unchanged, "oförändrad", "oförändrade")}.`
    );
  }
  if (run.entity === "invoices") {
    const skipped = count(s.skipped);
    return (
      `${plural(s.orders, "order", "order")}, ${kronor(s.total_amount)} inkl. moms` +
      (skipped ? `; ${skipped} väntar på kundnummer eller kund.` : ".")
    );
  }
  const without = count(s.without_number);
  return `${plural(s.records, run.entity === "customers" ? "kund" : "artikel", run.entity === "customers" ? "kunder" : "artiklar")}` +
    (without ? `, varav ${without} utan kundnummer.` : ".");
}

const ACTION_TEXT: Record<string, string> = {
  created: "Ny",
  updated: "Ändras",
  linked: "Kopplas",
  exported: "Exporterad",
};

function changeValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "inget";
  if (typeof value === "boolean") return value ? "ja" : "nej";
  return String(value);
}

const KEY_FIELDS: Record<ErpEntity | "invoices", string> = {
  customers: "customer_number",
  parts: "article_number",
  invoices: "order_number",
};

/** One change of a run: "Ändras K100 Berg AB: Timpris 850.00 → 900.00". */
export function changeText(change: RunChange, entity: ErpEntity | "invoices"): string {
  const action = ACTION_TEXT[change.action] ?? change.action;
  if (change.action === "exported") {
    return `${change.key} ${change.name ?? ""} (kundnr ${change.customer_number ?? "–"}): ${kronor(change.total_amount)}`;
  }
  // A new record's key is already in the line; whole_units follows its unit.
  const fields = Object.entries(change.fields ?? {})
    .filter(([field]) => change.action !== "created" || (field !== "whole_units" && field !== KEY_FIELDS[entity]))
    .map(([field, value]) =>
      change.action === "created"
        ? `${fieldLabel(entity, field)} ${changeValue(value.to)}`
        : `${fieldLabel(entity, field)} ${changeValue(value.from)} → ${changeValue(value.to)}`,
    );
  return `${action} ${change.key}${change.name ? ` ${change.name}` : ""}${fields.length ? `: ${fields.join(", ")}` : ""}`;
}

/** Whether `run` is a successful trial of exactly this file and kind. */
export function trialMatches(
  run: Pick<IntegrationRun, "dry_run" | "status" | "entity" | "file_size"> | null,
  entity: ErpEntity,
  file: { size: number } | null,
): boolean {
  return Boolean(run && file && run.dry_run && run.status === "succeeded" && run.entity === entity && run.file_size === file.size);
}

// -------------------------
// Profiles and the stock comparison
// -------------------------

export type ErpProfile = { key: string; label: string; note: string; config: IntegrationConfig };

/** The form for a profile, keeping the company's invoice start date. */
export function profileForm(profile: ErpProfile, settings: IntegrationSettings): SettingsForm {
  return settingsForm({ ...settings, config: profile.config });
}

export type StockDiff = {
  part_id: string;
  article_number: string;
  name: string;
  unit: string;
  ours: number;
  theirs: number;
  diff: number;
  // Only for roles that see prices.
  value: number | null;
};

export type StockComparison = {
  run_id: string | null;
  file_name: string | null;
  read_at: string | null;
  articles: number;
  unknown: number;
  diffs: StockDiff[];
};

/** "Fältkoll 5, affärssystemet 7,5: 2,5 l färre i Fältkoll". */
export function stockDiffText(diff: StockDiff): string {
  const amount = Math.abs(diff.diff).toLocaleString("sv-SE", { maximumFractionDigits: 3 });
  const direction = diff.diff < 0 ? "färre" : "fler";
  return `${amount} ${diff.unit} ${direction} i Fältkoll`;
}
