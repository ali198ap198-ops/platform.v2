// Imports from and exports to the ERP (Pyramid) as CSV or XML files: a
// copy of backend/app/workshop/integration/.

import {
  Fail,
  type Body,
  type Customer,
  type IntegrationRun,
  type Part,
  type State,
  conflict,
  invalid,
  localDate,
  money,
  newId,
  normalized,
  notFound,
  nowIso,
  record,
} from "./core.ts";
import { type FileAnswer, csvLine, encode, parseCsv } from "./files.ts";

const SYSTEM = "pyramid";
const MAX_FILE_BYTES = 5 * 1024 * 1024;

type FieldKind = "text" | "email" | "money" | "percent" | "quantity" | "date";
export type Field = { name: string; kind: FieldKind; max?: number; key?: boolean; required?: boolean };
const f = (name: string, kind: FieldKind = "text", extra: Partial<Field> = {}): Field => ({ name, kind, ...extra });

const FIELDS: Record<string, Field[]> = {
  customers: [
    f("customer_number", "text", { max: 50, key: true }), f("name", "text", { max: 255, required: true }), f("org_number", "text", { max: 20 }),
    f("address", "text", { max: 255 }), f("phone", "text", { max: 50 }), f("email", "email", { max: 255 }), f("hourly_rate", "money"),
    f("parts_discount_percent", "percent"), f("terms", "text", { max: 2000 }),
  ],
  parts: [
    f("article_number", "text", { max: 100, key: true }), f("name", "text", { max: 255 }), f("description", "text", { max: 2000 }),
    f("unit", "text", { max: 10 }), f("unit_price", "money"), f("purchase_price", "money"),
  ],
  // The ERP's stock balances, only to compare with (never booked).
  stock: [f("article_number", "text", { max: 100, key: true }), f("quantity", "quantity", { required: true })],
  invoice_orders: [
    f("order_number", "text", { key: true }), f("customer_number", "text", { required: true }), f("invoice_date", "date"), f("completed_date", "date"),
    f("customer_name"), f("org_number"), f("address"), f("email"), f("terms"), f("machine"), f("work_text"), f("net_amount", "money"),
    f("vat_percent", "percent"), f("vat_amount", "money"), f("total_amount", "money"),
  ],
  invoice_lines: [
    f("line_number", "quantity"), f("article_number", "text", { required: true }), f("description"), f("quantity", "quantity", { required: true }),
    f("unit"), f("unit_price", "money"), f("discount_percent", "percent"), f("amount", "money"),
  ],
};

type ColumnMap = { field: string; column: string };
type Mapping = { columns: ColumnMap[]; xml_root: string; xml_record: string };
type InvoiceMapping = {
  order_columns: ColumnMap[]; line_columns: ColumnMap[]; xml_root: string; xml_order: string; xml_lines: string; xml_line: string;
  labor_article: string; travel_article: string; callout_article: string; mileage_article: string;
};
export type Config = {
  file_format: "csv" | "xml"; encoding: string; delimiter: string; decimal_separator: string; date_format: string;
  has_header: boolean; decimal_units: string[]; customers: Mapping; parts: Mapping; stock: Mapping; invoices: InvoiceMapping;
};

const columns = (pairs: [string, string][]): ColumnMap[] => pairs.map(([field, column]) => ({ field, column }));

export function defaultConfig(): Config {
  return {
    file_format: "csv", encoding: "windows-1252", delimiter: ";", decimal_separator: ",", date_format: "YYYY-MM-DD", has_header: true,
    decimal_units: ["kg", "l", "m"],
    customers: {
      columns: columns([["customer_number", "Kundnr"], ["name", "Namn"], ["org_number", "Orgnr"], ["address", "Adress"], ["phone", "Telefon"],
        ["email", "Epost"], ["hourly_rate", "Timpris"], ["parts_discount_percent", "Rabatt"], ["terms", "Villkor"]]),
      xml_root: "Kunder", xml_record: "Kund",
    },
    parts: {
      columns: columns([["article_number", "Artikelnr"], ["name", "Benamning"], ["description", "Beskrivning"], ["unit", "Enhet"],
        ["unit_price", "Pris"], ["purchase_price", "Inpris"]]),
      xml_root: "Artiklar", xml_record: "Artikel",
    },
    stock: { columns: columns([["article_number", "Artikelnr"], ["quantity", "Saldo"]]), xml_root: "Saldon", xml_record: "Saldo" },
    invoices: {
      order_columns: columns([["order_number", "Ordernr"], ["invoice_date", "Fakturadatum"], ["customer_number", "Kundnr"], ["customer_name", "Kundnamn"],
        ["org_number", "Orgnr"], ["machine", "Maskin"], ["work_text", "Arbetsbeskrivning"], ["net_amount", "Netto"], ["vat_amount", "Moms"], ["total_amount", "Totalt"]]),
      line_columns: columns([["line_number", "Radnr"], ["article_number", "Artikelnr"], ["description", "Benamning"], ["quantity", "Antal"],
        ["unit", "Enhet"], ["unit_price", "Apris"], ["discount_percent", "Rabatt"], ["amount", "Belopp"]]),
      xml_root: "Ordrar", xml_order: "Order", xml_lines: "Rader", xml_line: "Rad",
      labor_article: "ARB", travel_article: "RES", callout_article: "FRAM", mileage_article: "MIL",
    },
  };
}

const DELIMITERS: Record<string, string> = { ";": ";", ",": ",", tab: "\t", "|": "|" };
const XML_NAME = /^[\p{L}_][\p{L}\p{N}_.-]*$/u;

function bad(message: string): never {
  throw invalid("config", `Value error, ${message}`);
}

function checkMapping(config: Config, entity: string, items: ColumnMap[]) {
  const known = new Map((FIELDS[entity] ?? []).map((field) => [field.name, field]));
  const fields = new Set<string>();
  const seen = new Set<string>();
  if (!Array.isArray(items) || !items.length) bad(`${entity}: map at least one field`);
  for (const item of items) {
    if (!known.has(item.field)) bad(`${entity}: unknown field '${item.field}'`);
    if (fields.has(item.field)) bad(`${entity}: the field '${item.field}' is mapped twice`);
    fields.add(item.field);
    const column = String(item.column ?? "").trim();
    if (!column) bad(`${entity}: a column has no name`);
    item.column = column;
    if (seen.has(column.toUpperCase())) bad(`${entity}: two fields have the column '${column}'`);
    seen.add(column.toUpperCase());
    if (config.has_header) {
      if (['"', "\r", "\n", DELIMITERS[config.delimiter] ?? ";"].some((char) => column.includes(char))) {
        bad(`${entity}: the column '${column}' holds a quote, line break or delimiter`);
      }
    } else if (!/^\d+$/.test(column) || Number(column) < 1 || Number(column) > 200) {
      bad(`${entity}: without a header row a column is its position, 1 to 200`);
    }
    if (config.file_format === "xml" && (!XML_NAME.test(column) || column.toLowerCase().startsWith("xml"))) bad(`'${column}' is not a valid XML element name`);
  }
  for (const field of known.values()) {
    if ((field.key || field.required) && !fields.has(field.name)) bad(`${entity}: the field '${field.name}' must be mapped`);
  }
}

function checkConfig(raw: unknown): Config {
  const config = raw as Config;
  if (!config || typeof config !== "object") throw invalid("config", "Field required");
  if (!["csv", "xml"].includes(config.file_format)) throw invalid("config.file_format", "Input should be 'csv' or 'xml'");
  if (!["utf-8", "windows-1252", "iso-8859-1"].includes(config.encoding)) throw invalid("config.encoding", "Input should be 'utf-8', 'windows-1252' or 'iso-8859-1'");
  if (!(config.delimiter in DELIMITERS)) throw invalid("config.delimiter", "Input should be ';', ',', 'tab' or '|'");
  checkMapping(config, "customers", config.customers?.columns);
  checkMapping(config, "parts", config.parts?.columns);
  checkMapping(config, "stock", config.stock?.columns);
  checkMapping(config, "invoice_orders", config.invoices?.order_columns);
  checkMapping(config, "invoice_lines", config.invoices?.line_columns);
  if (config.file_format === "csv") {
    const all = [...config.invoices.order_columns, ...config.invoices.line_columns].map((item) => item.column.toUpperCase());
    if (new Set(all).size !== all.length) bad("invoices: an order field and a row field have the same column");
  }
  for (const name of [config.customers.xml_root, config.customers.xml_record, config.parts.xml_root, config.parts.xml_record, config.stock.xml_root, config.stock.xml_record,
    config.invoices.xml_root, config.invoices.xml_order, config.invoices.xml_lines, config.invoices.xml_line]) {
    if (!XML_NAME.test(String(name ?? "")) || String(name).toLowerCase().startsWith("xml")) bad(`'${name}' is not a valid XML element name`);
  }
  config.decimal_units = [...new Set((config.decimal_units ?? []).map((unit) => unit.trim().toLowerCase()))].sort();
  return config;
}

function configOf(state: State): Config {
  if (!state.integration) return defaultConfig();
  const config = state.integration.config as unknown as Config;
  // Settings saved before stock balances could be read have no stock mapping.
  return config.stock ? config : { ...config, stock: defaultConfig().stock };
}

const PROFILE_NOTE = "En startpunkt, inte ett bekräftat format: jämför kolumnnamnen med en exportfil från ert system innan ni sparar.";

function renamed(config: Config, names: Record<string, Record<string, string>>, changes: Partial<Config> = {}): Config {
  const copy = { ...structuredClone(config), ...changes };
  for (const [entity, renames] of Object.entries(names)) {
    for (const item of (copy as unknown as Record<string, Mapping>)[entity]!.columns) item.column = renames[item.field] ?? item.column;
  }
  return copy;
}

/** Starting points for the settings (settings.py profiles). */
export function profiles() {
  const base = defaultConfig();
  const winbas = renamed(base, {
    customers: { customer_number: "Kundnummer", name: "Kundnamn", org_number: "Organisationsnummer", email: "E-post" },
    parts: { article_number: "Artikelnummer", name: "Benämning", unit_price: "Utpris", purchase_price: "Inpris" },
    stock: { article_number: "Artikelnummer", quantity: "Lagersaldo" },
  });
  const generic = renamed(base, { parts: { name: "Benämning" } }, { encoding: "utf-8" });
  return [
    { key: "pyramid", label: "Pyramid", note: PROFILE_NOTE, config: base },
    { key: "winbas", label: "Winbas", note: PROFILE_NOTE, config: winbas },
    { key: "generic", label: "Generisk CSV (UTF-8, semikolon, decimalkomma)", note: "Fungerar med Excel: spara som CSV UTF-8 med semikolon.", config: generic },
  ];
}

export function getSettings(state: State) {
  return {
    configured: state.integration !== null,
    system: SYSTEM,
    config: configOf(state),
    export_invoices_from: state.integration?.export_invoices_from ?? null,
    updated_at: state.integration?.updated_at ?? null,
    updated_by: state.integration?.updated_by ?? null,
    fields: Object.fromEntries(Object.entries(FIELDS).map(([entity, fields]) => [
      entity, fields.map((field) => ({ name: field.name, kind: field.kind, key: field.key ?? false, required: field.required ?? false })),
    ])),
  };
}

export function saveSettings(state: State, userId: string, body: Body) {
  const extra = Object.keys(body).filter((key) => key !== "config" && key !== "export_invoices_from");
  if (extra.length) throw invalid(extra[0] as string, "Extra inputs are not permitted");
  const config = checkConfig(structuredClone(body.config));
  const from = typeof body.export_invoices_from === "string" && body.export_invoices_from ? body.export_invoices_from : null;
  const before = (state.integration?.config ?? defaultConfig()) as Record<string, unknown>;
  const beforeFrom = state.integration?.export_invoices_from ?? null;
  const changed = Object.keys(config).filter((key) => JSON.stringify((config as unknown as Record<string, unknown>)[key]) !== JSON.stringify(before[key])).sort();
  state.integration = { config: config as unknown as Record<string, unknown>, export_invoices_from: from, updated_at: nowIso(), updated_by: userId };
  const details: Record<string, unknown> = { system: SYSTEM, changed };
  if (beforeFrom !== from) details.export_invoices_from = { from: beforeFrom, to: from };
  record(state, "integration.settings_changed", userId, "integration", null, details);
  return getSettings(state);
}

// -------------------------
// Values
// -------------------------

export class ValueProblem extends Error {}

function readDecimal(value: string, separator: string): number {
  let cleaned = value.replace(/[   ']/g, "");
  if (separator === ",") {
    if (cleaned.includes(".") && !cleaned.includes(",")) throw new ValueProblem("invalid_number");
    cleaned = cleaned.replaceAll(".", "").replace(",", ".");
  } else if (cleaned.includes(",")) {
    if (!cleaned.includes(".")) throw new ValueProblem("invalid_number");
    cleaned = cleaned.replaceAll(",", "");
  }
  if (cleaned.startsWith("+")) cleaned = cleaned.slice(1);
  if (!/^-?\d*\.?\d+$/.test(cleaned) && !/^-?\d+\.?$/.test(cleaned)) throw new ValueProblem("invalid_number");
  return Number(cleaned);
}

export function readValue(field: Field, value: string, config: Config): string | number {
  if (field.kind === "text" || field.kind === "email") {
    if (field.max !== undefined && value.length > field.max) throw new ValueProblem("too_long");
    if (field.kind === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) throw new ValueProblem("invalid_email");
    return value;
  }
  const number = readDecimal(value, config.decimal_separator);
  if (field.kind === "quantity") {
    // A stock balance: may be below zero in the ERP too; three decimals.
    if (Math.abs(number) > 999_999_999.999) throw new ValueProblem("too_large");
    if (Math.abs(number * 1000 - Math.round(number * 1000)) > 1e-6) throw new ValueProblem("too_many_decimals");
    return Math.round(number * 1000) / 1000;
  }
  if (number < 0) throw new ValueProblem("negative");
  if (field.kind === "money" && number > 99_999_999.99) throw new ValueProblem("too_large");
  if (field.kind === "percent" && number > 100) throw new ValueProblem("over_100_percent");
  if (Math.abs(number * 100 - Math.round(number * 100)) > 1e-6) throw new ValueProblem("too_many_decimals");
  return money(number);
}

function writeValue(field: Field | undefined, value: unknown, config: Config): string {
  if (value === null || value === undefined) return "";
  let shown: string;
  if (field?.kind === "date") {
    shown = String(value);
    return config.date_format === "YYYYMMDD" ? shown.replaceAll("-", "") : shown;
  }
  if (field?.kind === "money" || field?.kind === "percent") shown = Number(value).toFixed(2);
  else if (field?.kind === "quantity") shown = String(Math.round(Number(value) * 1000) / 1000);
  else return String(value);
  return config.decimal_separator === "," ? shown.replace(".", ",") : shown;
}

function formatted(record: Record<string, unknown>, entity: string, items: ColumnMap[], config: Config): Record<string, string> {
  const fields = new Map((FIELDS[entity] ?? []).map((field) => [field.name, field]));
  return Object.fromEntries(items.map((item) => [item.field, writeValue(fields.get(item.field), record[item.field], config)]));
}

// -------------------------
// Files
// -------------------------

type Problem = { code: string; row?: number; field?: string; column?: string; value?: string };
type SourceRow = { number: number; values: Record<string, string | null> };

function line(values: Record<string, string>, items: ColumnMap[], config: Config): string[] {
  if (config.has_header) return items.map((item) => values[item.field] ?? "");
  const cells = new Array<string>(Math.max(...items.map((item) => Number(item.column)))).fill("");
  for (const item of items) cells[Number(item.column) - 1] = values[item.field] ?? "";
  return cells;
}

function writeCsv(lines: Record<string, string>[], items: ColumnMap[], config: Config) {
  const delimiter = DELIMITERS[config.delimiter] ?? ";";
  const rows = config.has_header ? [csvLine(items.map((item) => item.column), delimiter)] : [];
  for (const values of lines) rows.push(csvLine(line(values, items, config), delimiter));
  return { content: encode(rows.map((row) => `${row}\r\n`).join(""), config.encoding), media: `text/csv; charset=${config.encoding}`, extension: "csv" };
}

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function xmlRecord(name: string, values: Record<string, string>, items: ColumnMap[], inner = ""): string {
  const children = items.map((item) => {
    const value = values[item.field] ?? "";
    return value ? `<${item.column}>${escapeXml(value)}</${item.column}>` : `<${item.column} />`;
  }).join("");
  return `<${name}>${children}${inner}</${name}>`;
}

function xmlFile(body: string, config: Config) {
  return { content: encode(`<?xml version='1.0' encoding='${config.encoding}'?>\n${body}`, config.encoding), media: `application/xml; charset=${config.encoding}`, extension: "xml" };
}

function decode(bytes: Uint8Array, encoding: string): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(3));
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) throw new Error("UTF-16");
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

const cell = (value: string | undefined | null) => (value ?? "").trim() || null;

function readCsv(bytes: Uint8Array, items: ColumnMap[], config: Config): { rows: SourceRow[]; problems: Problem[] } {
  let value: string;
  try {
    value = decode(bytes, config.encoding);
  } catch {
    return { rows: [], problems: [{ code: "invalid_encoding", value: config.encoding }] };
  }
  const parsed = parseCsv(value, DELIMITERS[config.delimiter] ?? ";");
  if (!parsed || value.includes("\u0000")) return { rows: [], problems: [{ code: "invalid_csv" }] };
  let positions: Map<string, number> | null = config.has_header ? null : new Map(items.map((item) => [item.field, Number(item.column) - 1]));
  const rows: SourceRow[] = [];
  const problems: Problem[] = [];
  for (const row of parsed) {
    if (!row.cells.some((text) => text.trim())) continue;
    if (!positions) {
      const names = new Map<string, number>();
      row.cells.forEach((text, index) => {
        const name = text.trim().replace(/^﻿/, "").toUpperCase();
        if (!name) return;
        if (names.has(name)) problems.push({ code: "duplicate_column", row: row.line, column: text.trim() });
        if (!names.has(name)) names.set(name, index);
      });
      positions = new Map();
      for (const item of items) {
        const index = names.get(item.column.toUpperCase());
        if (index === undefined) problems.push({ code: "missing_column", row: row.line, field: item.field, column: item.column });
        else positions.set(item.field, index);
      }
      if (problems.length) return { rows, problems };
      continue;
    }
    const known = positions;
    rows.push({ number: row.line, values: Object.fromEntries([...known].map(([field, index]) => [field, cell(row.cells[index])])) });
  }
  if (!positions) problems.push({ code: "empty_file" });
  return { rows, problems };
}

function readXml(bytes: Uint8Array, items: ColumnMap[], rootName: string, recordName: string): { rows: SourceRow[]; problems: Problem[] } {
  const value = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(value)) return { rows: [], problems: [{ code: "forbidden_xml" }] };
  if (typeof DOMParser === "undefined") return { rows: [], problems: [{ code: "invalid_xml" }] };
  const declared = /encoding=['"]([\w-]+)['"]/.exec(value)?.[1]?.toLowerCase();
  const textValue = declared && declared !== "utf-8" ? new TextDecoder(declared).decode(bytes) : value;
  const document = new DOMParser().parseFromString(textValue, "application/xml");
  if (document.getElementsByTagName("parsererror").length) return { rows: [], problems: [{ code: "invalid_xml" }] };
  const root = document.documentElement;
  if (root.localName.toUpperCase() !== rootName.toUpperCase()) return { rows: [], problems: [{ code: "wrong_root", column: rootName, value: root.localName }] };
  const byElement = new Map(items.map((item) => [item.column.toUpperCase(), item.field]));
  const rows: SourceRow[] = [];
  const problems: Problem[] = [];
  let number = 0;
  for (const element of Array.from(root.children)) {
    if (element.localName.toUpperCase() !== recordName.toUpperCase()) continue;
    number += 1;
    const values: Record<string, string | null> = Object.fromEntries(items.map((item) => [item.field, null]));
    const seen = new Set<string>();
    for (const child of Array.from(element.children)) {
      const field = byElement.get(child.localName.toUpperCase());
      if (!field) continue;
      if (seen.has(field)) problems.push({ code: "duplicate_element", row: number, field, column: child.localName });
      seen.add(field);
      values[field] = cell(child.textContent);
    }
    rows.push({ number, values });
  }
  if (!number) problems.push({ code: "empty_file" });
  return { rows, problems };
}

// -------------------------
// Runs
// -------------------------

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function stamp(): string {
  const at = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .format(new Date());
  return at.replace(" ", "-").replace(":", "");
}

function runResponse(run: IntegrationRun) {
  return {
    id: run.id, system: run.system, direction: run.direction, entity: run.entity, file_format: run.file_format, dry_run: run.dry_run,
    status: run.status, file_name: run.file_name, file_size: run.file_size, summary: run.summary, has_file: run.content !== null,
    repeat_of: run.repeat_of, created_by: run.created_by, created_at: run.created_at,
  };
}

export function runDetail(state: State, run: IntegrationRun) {
  const numbers = run.order_ids
    .map((id) => state.workOrders.find((order) => order.id === id)?.order_number)
    .filter((value): value is string => Boolean(value))
    .sort();
  return { ...runResponse(run), file_sha256: run.file_sha256, errors: run.errors, changes: run.changes, order_numbers: numbers };
}

export function listRuns(state: State, query: URLSearchParams) {
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return [...state.runs].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(offset, offset + limit).map(runResponse);
}

export function getRun(state: State, id: string): IntegrationRun {
  const run = state.runs.find((item) => item.id === id);
  if (!run) throw notFound("Run");
  return run;
}

export function runFile(state: State, id: string): FileAnswer {
  const run = getRun(state, id);
  if (!run.content || !run.media_type) throw notFound("File");
  return { bytes: fromBase64(run.content), mediaType: run.media_type, name: run.file_name };
}

async function newRun(userId: string, direction: "import" | "export", entity: string, config: Config, name: string, content: Uint8Array, dryRun = false): Promise<IntegrationRun> {
  return {
    id: newId(), system: SYSTEM, direction, entity, file_format: config.file_format, dry_run: dryRun, status: "succeeded", file_name: name,
    file_size: content.length, file_sha256: await sha256(content), summary: {}, errors: [], changes: [], content: null, media_type: null,
    repeat_of: null, order_ids: [], created_by: userId, created_at: nowIso(),
  };
}

async function finishExport(state: State, run: IntegrationRun, output: { content: Uint8Array; media: string; extension: string }, entity: string) {
  const names: Record<string, string> = { customers: "kunder", parts: "artiklar", invoices: "fakturaunderlag" };
  run.file_name = `${names[entity]}-${stamp()}.${output.extension}`;
  run.file_size = output.content.length;
  run.file_sha256 = await sha256(output.content);
  run.content = toBase64(output.content);
  run.media_type = output.media;
  record(state, "integration.exported", run.created_by, "integration_run", run.id, { system: SYSTEM, entity, file_name: run.file_name, ...run.summary });
  state.runs.push(run);
}

export async function exportRegister(state: State, userId: string, entity: string) {
  const config = configOf(state);
  const mapping = entity === "customers" ? config.customers : config.parts;
  let records: Record<string, unknown>[];
  let summary: Record<string, unknown>;
  if (entity === "customers") {
    const customers = state.customers.filter((customer) => !customer.archived_at).sort((a, b) => a.name.localeCompare(b.name));
    records = customers.map((customer) => ({ ...customer }));
    summary = { records: records.length, without_number: customers.filter((customer) => !customer.customer_number).length };
  } else {
    records = [...state.parts].sort((a, b) => a.article_number.localeCompare(b.article_number)).map((part) => ({ ...part }));
    summary = { records: records.length };
  }
  const lines = records.map((item) => formatted(item, entity, mapping.columns, config));
  const output = config.file_format === "csv"
    ? writeCsv(lines, mapping.columns, config)
    : xmlFile(`<${mapping.xml_root}>${lines.map((values) => xmlRecord(mapping.xml_record, values, mapping.columns)).join("")}</${mapping.xml_root}>`, config);
  const run = await newRun(userId, "export", entity, config, "", new Uint8Array());
  run.summary = summary;
  await finishExport(state, run, output, entity);
  return runDetail(state, run);
}

function exported(state: State): Set<string> {
  return new Set(state.runs.flatMap((run) => run.order_ids));
}

function startOf(day: string): string {
  // Midnight in Sweden: an hour or two before midnight UTC.
  const guess = Date.parse(`${day}T00:00:00Z`);
  for (const hours of [1, 2]) {
    const candidate = new Date(guess - hours * 3_600_000).toISOString();
    if (localDate(candidate) === day && localDate(new Date(guess - (hours + 1) * 3_600_000).toISOString()) !== day) return candidate;
  }
  return new Date(guess).toISOString();
}

function pendingOrders(state: State, from: string) {
  const done = exported(state);
  const start = startOf(from);
  return state.workOrders
    .filter((order) => order.status === "invoiced" && (order.invoiced_at ?? "") >= start && !done.has(order.id))
    .map((order) => ({ order, basis: state.bases.find((basis) => basis.work_order_id === order.id) }))
    .filter((row): row is { order: State["workOrders"][number]; basis: State["bases"][number] } => row.basis !== undefined)
    .sort((a, b) => (a.order.invoiced_at ?? "").localeCompare(b.order.invoiced_at ?? "") || a.order.order_number.localeCompare(b.order.order_number));
}

function problemOf(state: State, basis: State["bases"][number]): string | null {
  if (!basis.customer_id) return "no_customer";
  const customer = state.customers.find((item) => item.id === basis.customer_id);
  return customer?.customer_number ? null : "no_customer_number";
}

export function pendingInvoices(state: State) {
  const from = state.integration?.export_invoices_from ?? null;
  if (!from) return { export_invoices_from: null, orders: [] };
  return {
    export_invoices_from: from,
    orders: pendingOrders(state, from).map(({ order, basis }) => ({
      work_order_id: order.id, order_number: order.order_number, invoiced_at: order.invoiced_at, customer_name: basis.customer_name,
      customer_number: state.customers.find((item) => item.id === basis.customer_id)?.customer_number ?? null,
      total_amount: basis.total_amount.toFixed(2), problem: problemOf(state, basis),
    })),
  };
}

const LINE_ARTICLE: Record<string, keyof InvoiceMapping> = {
  labor: "labor_article", travel_time: "travel_article", callout: "callout_article", mileage: "mileage_article",
};

async function exportInvoices(state: State, userId: string, pending: ReturnType<typeof pendingOrders>, repeatOf: string | null) {
  const config = configOf(state);
  const mapping = config.invoices;
  const skipped: Problem[] = [];
  const ready: typeof pending = [];
  const invoices: { order: Record<string, unknown>; lines: Record<string, unknown>[] }[] = [];
  for (const row of pending) {
    const problem = problemOf(state, row.basis);
    if (problem) {
      skipped.push({ code: problem, value: row.order.order_number });
      continue;
    }
    const customer = state.customers.find((item) => item.id === row.basis.customer_id) as Customer;
    ready.push(row);
    invoices.push({
      order: {
        order_number: row.basis.order_number, customer_number: customer.customer_number, invoice_date: localDate(row.order.invoiced_at),
        completed_date: localDate(row.order.completed_at), customer_name: row.basis.customer_name, org_number: row.basis.customer_org_number,
        address: row.basis.customer_address, email: row.basis.customer_email, terms: row.basis.customer_terms, machine: row.basis.machine,
        work_text: row.basis.work_text, net_amount: row.basis.net_amount, vat_percent: row.basis.vat_percent, vat_amount: row.basis.vat_amount,
        total_amount: row.basis.total_amount,
      },
      lines: row.basis.lines.map((item, index) => ({
        line_number: index + 1, description: item.description, quantity: item.quantity, unit: item.unit, unit_price: item.unit_price,
        discount_percent: item.discount_percent, amount: item.amount,
        article_number: item.kind === "part" ? item.article_number : mapping[LINE_ARTICLE[item.kind] as keyof InvoiceMapping],
      })),
    });
  }
  if (!invoices.length) throw conflict("No invoiced orders are ready to export");
  let output;
  if (config.file_format === "csv") {
    const lines: Record<string, string>[] = [];
    for (const invoice of invoices) {
      const order = formatted(invoice.order, "invoice_orders", mapping.order_columns, config);
      for (const item of invoice.lines) lines.push({ ...order, ...formatted(item, "invoice_lines", mapping.line_columns, config) });
    }
    output = writeCsv(lines, [...mapping.order_columns, ...mapping.line_columns], config);
  } else {
    const orders = invoices.map((invoice) => {
      const rows = invoice.lines.map((item) => xmlRecord(mapping.xml_line, formatted(item, "invoice_lines", mapping.line_columns, config), mapping.line_columns)).join("");
      return xmlRecord(mapping.xml_order, formatted(invoice.order, "invoice_orders", mapping.order_columns, config), mapping.order_columns, `<${mapping.xml_lines}>${rows}</${mapping.xml_lines}>`);
    }).join("");
    output = xmlFile(`<${mapping.xml_root}>${orders}</${mapping.xml_root}>`, config);
  }
  const run = await newRun(userId, "export", "invoices", config, "", new Uint8Array());
  run.repeat_of = repeatOf;
  run.summary = {
    orders: ready.length, lines: invoices.reduce((sum, invoice) => sum + invoice.lines.length, 0), skipped: skipped.length,
    net_amount: money(ready.reduce((sum, row) => sum + row.basis.net_amount, 0)).toFixed(2),
    total_amount: money(ready.reduce((sum, row) => sum + row.basis.total_amount, 0)).toFixed(2),
  };
  run.errors = skipped;
  run.changes = ready.map((row) => ({
    action: "exported", key: row.basis.order_number, name: row.basis.customer_name,
    customer_number: state.customers.find((item) => item.id === row.basis.customer_id)?.customer_number ?? null,
    total_amount: row.basis.total_amount.toFixed(2),
  }));
  run.order_ids = ready.map((row) => row.order.id);
  await finishExport(state, run, output, "invoices");
  return runDetail(state, run);
}

export async function exportEntity(state: State, userId: string, entity: string) {
  if (entity === "customers" || entity === "parts") return exportRegister(state, userId, entity);
  if (entity !== "invoices") throw invalid("entity", "Input should be 'customers', 'parts' or 'invoices'");
  const from = state.integration?.export_invoices_from;
  if (!from) throw conflict("Set from which invoicing date orders are exported before the first export");
  return exportInvoices(state, userId, pendingOrders(state, from), null);
}

export async function repeatExport(state: State, userId: string, runId: string) {
  const earlier = getRun(state, runId);
  if (earlier.direction !== "export" || earlier.entity !== "invoices" || earlier.status !== "succeeded") {
    throw conflict("Only an export of invoice bases can be made again");
  }
  const pending = earlier.order_ids
    .map((id) => ({ order: state.workOrders.find((order) => order.id === id), basis: state.bases.find((basis) => basis.work_order_id === id) }))
    .filter((row): row is ReturnType<typeof pendingOrders>[number] => row.order !== undefined && row.basis !== undefined);
  return exportInvoices(state, userId, pending, earlier.id);
}

const logged = (value: unknown) => (typeof value === "number" ? value.toFixed(2) : value);
const change = (current: unknown, next: unknown) => (current === next ? null : { from: logged(current), to: logged(next) });

export async function importFile(state: State, userId: string, entity: string, file: { name: string; bytes: Uint8Array }, dryRun: boolean) {
  if (entity !== "customers" && entity !== "parts") throw invalid("entity", "Input should be 'customers' or 'parts'");
  if (file.bytes.length > MAX_FILE_BYTES) throw new Fail(413, "The file is larger than 5 MB");
  const config = configOf(state);
  const mapping = entity === "customers" ? config.customers : config.parts;
  const fields = new Map((FIELDS[entity] ?? []).map((field) => [field.name, field]));
  const columnOf = new Map(mapping.columns.map((item) => [item.field, item.column]));
  const run = await newRun(userId, "import", entity, config, (file.name.split(/[\\/]/).pop() || "fil").slice(0, 255), file.bytes, dryRun);
  const parsed = config.file_format === "xml" ? readXml(file.bytes, mapping.columns, mapping.xml_root, mapping.xml_record) : readCsv(file.bytes, mapping.columns, config);
  const summary: Record<string, unknown> = { rows: parsed.rows.length };
  const fail = (problems: Problem[]) => {
    run.status = "failed";
    run.errors = problems.slice(0, 500);
    run.summary = { ...summary, errors: problems.length };
    state.runs.push(run);
    return runDetail(state, run);
  };
  if (parsed.problems.length) return fail(parsed.problems);
  const problems: Problem[] = [];
  const rows: [number, Record<string, string | number>][] = parsed.rows.map((row) => {
    const values: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(row.values)) {
      const field = fields.get(name) as Field;
      if (value === null) {
        if (field.key || field.required) problems.push({ code: "required", row: row.number, field: name, column: columnOf.get(name) });
        continue;
      }
      try {
        values[name] = readValue(field, value, config);
      } catch (error) {
        problems.push({ code: error instanceof ValueProblem ? error.message : "invalid_value", row: row.number, field: name, column: columnOf.get(name), value: value.slice(0, 100) });
      }
    }
    return [row.number, values];
  });
  const plan: { row: number; action: string; key: string; name: string; fields: Record<string, unknown>; target: Customer | Part | null; values: Record<string, string | number> }[] = [];
  const seen = new Set<string>();
  if (entity === "customers") {
    const byNumber = new Map(state.customers.filter((item) => item.customer_number).map((item) => [normalized(item.customer_number as string), item]));
    const byName = new Map<string, Customer[]>();
    for (const item of state.customers) {
      if (!item.customer_number) byName.set(normalized(item.name), [...(byName.get(normalized(item.name)) ?? []), item]);
    }
    const linked = new Set<string>();
    for (const [row, values] of rows) {
      if (!("customer_number" in values) || !("name" in values)) continue;
      const key = normalized(String(values.customer_number));
      if (seen.has(key)) {
        problems.push({ code: "duplicate_key", row, field: "customer_number", value: String(values.customer_number) });
        continue;
      }
      seen.add(key);
      let target: Customer | null = byNumber.get(key) ?? null;
      let action = "updated";
      if (!target) {
        const candidates = (byName.get(normalized(String(values.name))) ?? []).filter((item) => !linked.has(item.id));
        if (candidates.length === 1) {
          target = candidates[0] as Customer;
          action = "linked";
          linked.add(target.id);
        } else {
          action = "created";
        }
      }
      const changes: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(values)) {
        if (!target) changes[name] = { from: null, to: logged(value) };
        else if (name !== "customer_number" || action === "linked") {
          const item = change((target as Record<string, unknown>)[name], value);
          if (item) changes[name] = item;
        }
      }
      if (target && !Object.keys(changes).length) action = "unchanged";
      plan.push({ row, action, key: String(values.customer_number), name: String(values.name), fields: changes, target, values });
    }
  } else {
    for (const [row, values] of rows) {
      if (!("article_number" in values)) continue;
      const key = normalized(String(values.article_number));
      if (seen.has(key)) {
        problems.push({ code: "duplicate_key", row, field: "article_number", value: String(values.article_number) });
        continue;
      }
      seen.add(key);
      const number = state.partNumbers.find((item) => !item.retired_at && normalized(item.number) === key);
      const part = number ? state.parts.find((item) => item.id === number.part_id) ?? null : null;
      if (!part) {
        if (state.barcodes.some((item) => normalized(item.code) === key)) {
          problems.push({ code: "number_is_barcode", row, field: "article_number", value: String(values.article_number) });
          continue;
        }
        if (!("name" in values)) {
          problems.push({ code: "required_for_new", row, field: "name" });
          continue;
        }
        const unit = String(values.unit ?? "st");
        const created = { unit, unit_price: 0, ...values };
        const changes: Record<string, unknown> = Object.fromEntries(Object.entries(created).map(([name, value]) => [name, { from: null, to: logged(value) }]));
        changes.whole_units = { from: null, to: !config.decimal_units.includes(unit.toLowerCase()) };
        plan.push({ row, action: "created", key: String(values.article_number), name: String(values.name), fields: changes, target: null, values: created });
        continue;
      }
      const changes: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(values)) {
        if (name === "article_number") continue;
        const item = change((part as Record<string, unknown>)[name], value);
        if (item) changes[name] = item;
      }
      plan.push({ row, action: Object.keys(changes).length ? "updated" : "unchanged", key: String(values.article_number), name: String(values.name ?? part.name), fields: changes, target: part, values });
    }
  }
  if (problems.length) return fail(problems.sort((a, b) => (a.row ?? 0) - (b.row ?? 0) || (a.field ?? "").localeCompare(b.field ?? "")));
  const counts = (action: string) => plan.filter((item) => item.action === action).length;
  run.summary = { ...summary, created: counts("created"), updated: counts("updated"), linked: counts("linked"), unchanged: counts("unchanged"), errors: 0 };
  run.changes = plan.filter((item) => item.action !== "unchanged").map((item) => ({ row: item.row, action: item.action, key: item.key, name: item.name, fields: item.fields }));
  if (dryRun) {
    state.runs.push(run);
    return runDetail(state, run);
  }
  for (const item of plan) {
    if (entity === "customers") {
      if (item.action === "created") {
        state.customers.push({
          id: newId(), name: String(item.values.name), customer_number: String(item.values.customer_number), phone: (item.values.phone as string) ?? null,
          address: (item.values.address as string) ?? null, email: (item.values.email as string) ?? null, org_number: (item.values.org_number as string) ?? null,
          hourly_rate: (item.values.hourly_rate as number) ?? null, parts_discount_percent: (item.values.parts_discount_percent as number) ?? 0,
          terms: (item.values.terms as string) ?? null, archived_at: null, archived_by: null, created_at: nowIso(),
        });
      } else if (item.action === "updated" || item.action === "linked") {
        Object.assign(item.target as Customer, item.values);
        record(state, "customer.updated", userId, "customer", (item.target as Customer).id, { name: (item.target as Customer).name, changes: item.fields, import_run_id: run.id });
      }
    } else if (item.action === "created") {
      const unit = String(item.values.unit);
      const part: Part = {
        id: newId(), article_number: String(item.values.article_number), name: String(item.values.name), description: (item.values.description as string) ?? null,
        unit, whole_units: !config.decimal_units.includes(unit.toLowerCase()), unit_price: Number(item.values.unit_price),
        purchase_price: (item.values.purchase_price as number) ?? null, min_level: null, max_level: null, supplier_id: null, supplier_article_number: null, lead_time_days: null, default_location_id: null, tracking: "none",
        tracks_best_before: false, image: null, image_file: null, created_at: nowIso(),
      };
      state.parts.push(part);
      state.sequence += 1;
      state.partNumbers.push({
        id: newId(), sequence: state.sequence, part_id: part.id, number: part.article_number, kind: "primary", note: null,
        created_by: userId, created_at: part.created_at, retired_at: null, retired_by: null,
      });
    } else if (item.action === "updated") {
      const part = item.target as Part;
      for (const name of Object.keys(item.fields)) {
        if (name === "unit_price" || name === "purchase_price") {
          record(state, "part.price_changed", userId, "part", part.id, {
            article_number: part.article_number, price: name === "unit_price" ? "sales" : "purchase",
            from: logged((part as Record<string, unknown>)[name]), to: logged(item.values[name]), import_run_id: run.id,
          });
        }
        (part as Record<string, unknown>)[name] = item.values[name];
      }
    }
  }
  record(state, "integration.imported", userId, "integration_run", run.id, { system: SYSTEM, entity, file_name: run.file_name, ...run.summary });
  state.runs.push(run);
  return runDetail(state, run);
}


// -------------------------
// Stock balances from the ERP, to compare with (service.py import_stock)
// -------------------------

function partByNumber(state: State, number: string): Part | null {
  const key = normalized(number);
  const found = state.partNumbers.find((item) => !item.retired_at && normalized(item.number) === key);
  return found ? state.parts.find((part) => part.id === found.part_id) ?? null : null;
}

export async function importStock(state: State, userId: string, file: { name: string; bytes: Uint8Array }) {
  if (file.bytes.length > MAX_FILE_BYTES) throw new Fail(413, "The file is larger than 5 MB");
  const config = configOf(state);
  const mapping = config.stock;
  const fields = new Map((FIELDS.stock ?? []).map((field) => [field.name, field]));
  const columnOf = new Map(mapping.columns.map((item) => [item.field, item.column]));
  const run = await newRun(userId, "import", "stock", config, (file.name.split(/[\\/]/).pop() || "fil").slice(0, 255), file.bytes);
  const parsed = config.file_format === "xml" ? readXml(file.bytes, mapping.columns, mapping.xml_root, mapping.xml_record) : readCsv(file.bytes, mapping.columns, config);
  const summary: Record<string, unknown> = { rows: parsed.rows.length };
  const fail = (problems: Problem[]) => {
    run.status = "failed";
    run.errors = problems.slice(0, 500);
    run.summary = { ...summary, errors: problems.length };
    state.runs.push(run);
    return runDetail(state, run);
  };
  if (parsed.problems.length) return fail(parsed.problems);
  const problems: Problem[] = [];
  const totals = new Map<string, number>();
  for (const row of parsed.rows) {
    const values: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(row.values)) {
      const field = fields.get(name) as Field;
      if (value === null) {
        problems.push({ code: "required", row: row.number, field: name, column: columnOf.get(name) });
        continue;
      }
      try {
        values[name] = readValue(field, value, config);
      } catch (error) {
        problems.push({ code: error instanceof ValueProblem ? error.message : "invalid_value", row: row.number, field: name, column: columnOf.get(name), value: value.slice(0, 100) });
      }
    }
    if ("article_number" in values && "quantity" in values) {
      const key = String(values.article_number).trim();
      // The same article on several rows (one per warehouse): added up.
      totals.set(key, Math.round(((totals.get(key) ?? 0) + Number(values.quantity)) * 1000) / 1000);
    }
  }
  if (!totals.size && !problems.length) problems.push({ code: "required", field: "article_number", column: columnOf.get("article_number") });
  if (problems.length) return fail(problems);
  const keys = [...totals.keys()].sort();
  const matched = keys.filter((key) => partByNumber(state, key)).length;
  run.summary = { ...summary, articles: keys.length, matched, unknown: keys.length - matched, errors: 0 };
  run.changes = keys.map((key) => ({ action: "balance", key, quantity: String(totals.get(key)) }));
  record(state, "integration.imported", userId, "integration_run", run.id, { system: SYSTEM, entity: "stock", file_name: run.file_name, ...run.summary });
  state.runs.push(run);
  return runDetail(state, run);
}

/** Fältkoll's balance (main store and vans) against the ERP's latest file. */
export function stockComparison(state: State, withValue: boolean) {
  const run = [...state.runs].reverse().find((item) => item.entity === "stock" && item.status === "succeeded");
  if (!run) return { run_id: null, file_name: null, read_at: null, articles: 0, unknown: 0, diffs: [] };
  const theirs = (run.changes as { action?: string; key: string; quantity: string }[]).filter((each) => each.action === "balance");
  let unknown = 0;
  const diffs = [];
  for (const each of theirs) {
    const part = partByNumber(state, each.key);
    if (!part) {
      unknown += 1;
      continue;
    }
    const own = Math.round(state.balances.filter((item) => item.part_id === part.id).reduce((sum, item) => sum + item.quantity, 0) * 1000) / 1000;
    const diff = Math.round((own - Number(each.quantity)) * 1000) / 1000;
    if (diff === 0) continue;
    const price = part.purchase_price ?? part.unit_price;
    diffs.push({
      part_id: part.id, article_number: part.article_number, name: part.name, unit: part.unit,
      ours: String(own), theirs: each.quantity, diff: String(diff),
      value: withValue && price !== null ? money(diff * price).toFixed(2) : null,
    });
  }
  diffs.sort((a, b) => Math.abs(Number(b.value ?? 0)) - Math.abs(Number(a.value ?? 0)) || Math.abs(Number(b.diff)) - Math.abs(Number(a.diff)) || a.article_number.localeCompare(b.article_number));
  return { run_id: run.id, file_name: run.file_name, read_at: run.created_at, articles: theirs.length, unknown, diffs };
}
