// Lägg upp lagret: a company's own lists of articles (with opening
// balances), customers and machines read in at once. A copy of
// backend/app/workshop/setup_import.py: the same column names, the same
// guesses from values, the same plans and the same answers.

import {
  Fail,
  newId,
  normalized,
  nowIso,
  record,
  type Customer,
  type Machine,
  type Part,
  type State,
} from "./core.ts";
import { parseCsv } from "./files.ts";
import { ValueProblem, defaultConfig, readValue, type Field } from "./integration.ts";
import { defaultLocation, post } from "./stock.ts";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 100;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const SAMPLE_ROWS = 5;
const MAX_PROBLEMS = 50;
const MAX_EXAMPLES = 25;

export const ENTITIES = ["parts", "customers", "machines"] as const;
type Entity = (typeof ENTITIES)[number];

const FILE_TOO_LARGE = "The file is larger than 5 MB";
const OLD_EXCEL = "Old Excel files (.xls) cannot be read; save the file as .xlsx or CSV";
const UNREADABLE = "The file is neither an Excel workbook (.xlsx) nor a text file with columns";
const NO_COLUMNS = "The file has no row with column names";
const TOO_MANY_ROWS = `The file has more than ${MAX_ROWS} rows; split it`;

// -------------------------
// Fields
// -------------------------

type SetupField = { field: Field; names: string[]; required: boolean };

const sf = (name: string, kind: Field["kind"] = "text", max: number | undefined, names: string, required = false): SetupField => ({
  field: { name, kind, max },
  names: names.split(" ").filter(Boolean),
  required,
});

const PART_FIELDS: SetupField[] = [
  sf("article_number", "text", 100, "artikelnr artikelnummer artnr artikelkod produktnummer produktnr prodnr artikelid artikel art reservdelsnr reservdelsnummer detaljnr detaljnummer varunr varunummer itemno itemnumber partno partnumber articlenumber sku nummer nr kod id", true),
  sf("name", "text", 255, "benamning artikelnamn artikelbenamning produktnamn produktbenamning varunamn varubenamning benamning1 namn name itemname beskrivning"),
  sf("description", "text", 2000, "beskrivning langtext benamning2 extratext langbeskrivning text description info"),
  sf("unit", "text", 10, "enhet enh eh enhetskod forsaljningsenhet lagerenhet unit forpackning"),
  sf("unit_price", "money", undefined, "utpris forsaljningspris pris1 prislista1 utpris1 grundpris prisexkl prisexklmoms prisexmoms utprisexmoms listpris bruttopris pris apris kundpris nettopris price salesprice"),
  sf("purchase_price", "money", undefined, "inpris inkopspris kalkylpris kostpris senasteinpris fastinpris standardinpris snittinpris snittpris genomsnittsinpris anskaffningspris sjalvkostnad cost purchaseprice"),
  sf("quantity", "quantity", undefined, "lagersaldo saldo ilager antalilager fysisktsaldo saldototalt totaltsaldo lagerantal lager antal disponibelt disponibeltantal qty quantity stock onhand"),
  sf("min_level", "quantity", undefined, "bestallningspunkt bestpunkt bestpkt minsaldo minlager minantal minimilager sakerhetslager min minimum reorderpoint"),
];

const CUSTOMER_FIELDS: SetupField[] = [
  sf("customer_number", "text", 50, "kundnr kundnummer kundkod kundid customerno customernumber customerid nummer nr kod id"),
  sf("name", "text", 255, "kundnamn namn namn1 foretag foretagsnamn bolagsnamn firma fakturanamn kund name company soknamn", true),
  sf("org_number", "text", 20, "orgnr organisationsnummer organisationsnr orgnummer personnrorgnr orgnrpersonnr personorgnr orgno personnummer"),
  sf("address", "text", 255, "adress gatuadress postadress utdelningsadress fakturaadress besoksadress adress1 gatuadress1 postadress1 address street"),
  sf("postal_code", "text", 10, "postnr postnummer postnr1 postnummer1 fakturapostnr zip zipcode postcode"),
  sf("city", "text", 100, "ort postort ort1 fakturaort stad city town"),
  sf("phone", "text", 50, "telefon tel telefonnr telefonnummer telnr telefon1 tel1 vaxel mobil mobilnr mobilnummer mobiltelefon phone"),
  sf("email", "email", 255, "epost email epostadress emailadress mailadress mail epost1 fakturaepost epostfaktura fakturamail emailfaktura"),
  sf("hourly_rate", "money", undefined, "timpris timdebitering debiteringspris timkostnad"),
  sf("parts_discount_percent", "percent", undefined, "rabatt rabattprocent rabattsats materialrabatt delrabatt artikelrabatt"),
  sf("terms", "text", 2000, "betalningsvillkor villkor betvillkor betvillk"),
];

const MACHINE_FIELDS: SetupField[] = [
  sf("machine_number", "text", 50, "maskinnr maskinnummer mknr mk internnr internnummer maskinid fordonsnr fordonsnummer objektnr objektnummer objektkod inventarienr inventarienummer nummer nr id"),
  sf("make", "text", 100, "fabrikat marke tillverkare make brand manufacturer"),
  sf("model", "text", 255, "modell maskinmodell modellbeteckning maskintyp maskin typ model benamning beskrivning"),
  sf("registration_number", "text", 30, "regnr registreringsnummer registreringsnr regnummer reg registrering"),
  sf("serial_number", "text", 100, "serienr serienummer tillverkningsnr tillverkningsnummer tillvnr chassinr chassinummer vin serial serialnumber"),
  sf("year", "quantity", undefined, "arsmodell modellar tillverkningsar tillvar ar year"),
  sf("notes", "text", 2000, "anteckning anteckningar notering noteringar kommentar notes"),
  sf("customer_number", "text", 50, "kundnr kundnummer kundkod agarnr kundid"),
  sf("customer_name", "text", 255, "kundnamn kund agare agarnamn namn foretag"),
];

const SETUP_FIELDS: Record<Entity, SetupField[]> = { parts: PART_FIELDS, customers: CUSTOMER_FIELDS, machines: MACHINE_FIELDS };

const words = (text: string) => text.split(" ").filter(Boolean);

// A title holding one of these is not the field even when it starts or
// ends with one of its names.
const NOT: Record<string, string[]> = {
  article_number: words("lev alternativ ean kund streck"),
  name: words("lev kund lagerplats grupp kontakt anvandar"),
  description: ["lev"],
  unit_price: words("datum valuta faktor andr kalkyl kost"),
  purchase_price: words("datum valuta faktor andr"),
  quantity: words("order bestallt reserv tillverk max min punkt varde pris forpack datum"),
  min_level: ["max"],
  customer_number: words("lev org person tel post fax mobil"),
  name_customers: words("lev kontakt anvandar fil"),
  org_number: [],
  address: words("epost mail webb hemsida www ip"),
  phone: ["fax"],
  registration_number: [],
};

// Names trusted only as the whole title.
const WHOLE_ONLY = new Set(words(
  "nummer nr kod id namn name pris antal lager art artikel text typ ar min reg mk kund maskin mail tel info ort stad enh eh vin minimum year make model brand unit cost stock price foretag firma modell",
));

const SOURCES: Record<string, Set<string>> = {
  winbas: new Set(words("produktnummer produktnr lagerplacering produktgrupp maxlagerantal pris1 prislista1 orderantal bestalltantal soknamn leverantorensartikelnummer kundnummer")),
  pyramid: new Set(words("artikelkod varugrupp kalkylpris grundpris prisexkl kundkod momskod leverantorskod objektkod artikeltyp")),
};

/** A header as compared: lower case, Swedish letters as a and o, only letters and digits. */
function plain(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

function score(entity: Entity, item: SetupField, title: string): number {
  if (!title) return 0;
  const bare = title.replace(/[0-9]+$/, "") || title;
  const banned = NOT[`${item.field.name}_${entity}`] ?? NOT[item.field.name] ?? [];
  let best = 0;
  for (const [rank, name] of item.names.entries()) {
    if (title === name) return 1000 - rank;
    if (bare === name && !WHOLE_ONLY.has(name)) {
      best = Math.max(best, 800 - rank);
    } else if (
      name.length >= 5 && !WHOLE_ONLY.has(name) && (title.startsWith(name) || title.endsWith(name)) &&
      !banned.some((word) => title.replace(name, "").includes(word))
    ) {
      best = Math.max(best, 500 - rank);
    }
  }
  return best;
}

type Mapping = Record<string, string | null>;

function assign(entity: Entity, headers: string[]): Mapping {
  const pairs: [number, number, string, string][] = [];
  for (const header of headers) {
    const title = plain(header);
    SETUP_FIELDS[entity].forEach((item, order) => {
      const value = score(entity, item, title);
      if (value) pairs.push([value, -order, item.field.name, header]);
    });
  }
  const result: Mapping = Object.fromEntries(SETUP_FIELDS[entity].map((item) => [item.field.name, null]));
  const taken = new Set<string>();
  // Python's sorted(reverse=True) over (score, -order, name, header).
  pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || (a[2] < b[2] ? 1 : a[2] > b[2] ? -1 : 0) || (a[3] < b[3] ? 1 : a[3] > b[3] ? -1 : 0));
  for (const [, , name, header] of pairs) {
    if (result[name] === null && !taken.has(header)) {
      result[name] = header;
      taken.add(header);
    }
  }
  return result;
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i;
const ORG_NUMBER = /^(16|19|20)?\d{6}-?\d{4}$/;
const POSTAL_CODE = /^(SE-?)?\d{3} ?\d{2}$/i;
const PHONE = /^(\+\d{1,3}|00\d{1,3}|0)[\d\s\-()/]{5,18}$/;
const POSTAL_TOWN = /^(SE-?)?\d{3} ?\d{2}\s+\D/i;
const REGISTRATION = /^[A-ZÅÄÖ]{3} ?\d{2}[A-Z0-9]$/i;
const UNITS = new Set(words("st st. styck pcs m meter mm cm kg g l liter lit h tim timme par set sats forp förp förp. pkt paket rle rulle fl flaska dunk hink ask kartong m2 m3 pall ea"));

const SHAPES: [Entity, string, (text: string) => boolean][] = [
  ["customers", "email", (text) => EMAIL.test(text)],
  ["customers", "org_number", (text) => ORG_NUMBER.test(text)],
  ["customers", "postal_code", (text) => POSTAL_CODE.test(text)],
  ["customers", "city", (text) => POSTAL_TOWN.test(text)],
  ["customers", "phone", (text) => PHONE.test(text) && (text.match(/\d/g) ?? []).length >= 7],
  ["machines", "registration_number", (text) => REGISTRATION.test(text)],
  ["machines", "year", (text) => /^\d+$/.test(text) && Number(text) >= 1950 && Number(text) <= new Date().getFullYear() + 1],
  ["parts", "unit", (text) => UNITS.has(text.trim().toLowerCase())],
];

type Row = [number, (string | null)[]];
type Table = { kind: "xlsx" | "csv"; headers: string[]; rows: Row[]; sheet: string | null };

function columnValues(table: Table, header: string, limit = 200): string[] {
  const index = table.headers.indexOf(header);
  const values: string[] = [];
  for (const [, cells] of table.rows) {
    const cell = cells[index];
    if (cell) {
      values.push(cell.trim());
      if (values.length >= limit) break;
    }
  }
  return values;
}

function byContent(table: Table, entity: Entity, mapping: Mapping): string[] {
  const taken = new Set(Object.values(mapping).filter((column): column is string => Boolean(column)));
  const guessed: string[] = [];
  for (const [shapeEntity, name, fits] of SHAPES) {
    if (shapeEntity !== entity || !(name in mapping) || mapping[name] !== null) continue;
    for (const header of table.headers) {
      if (taken.has(header)) continue;
      const values = columnValues(table, header);
      if (values.length >= 1 && values.filter(fits).length >= Math.max(1, 0.8 * values.length)) {
        mapping[name] = header;
        taken.add(header);
        guessed.push(name);
        break;
      }
    }
  }
  return guessed;
}

const GENERIC = new Set(words("nummer nr kod id namn name benamning beskrivning kund"));

function chooseEntity(suggestions: Record<Entity, Mapping>): Entity {
  const weight = (entity: Entity) =>
    Object.values(suggestions[entity]).reduce((sum, column) => sum + (column ? (GENERIC.has(plain(column)) ? 0.5 : 1) : 0), 0);
  const scores = Object.fromEntries(ENTITIES.map((entity) => [entity, weight(entity)])) as Record<Entity, number>;
  if (!suggestions.parts.article_number) scores.parts = 0;
  const best = Math.max(...Object.values(scores));
  return best ? ENTITIES.find((entity) => scores[entity] === best) ?? "parts" : "parts";
}

function recognise(table: Table) {
  const titles = new Set(table.headers.map(plain));
  const hits = Object.fromEntries(Object.entries(SOURCES).map(([source, names]) => [source, [...titles].filter((title) => names.has(title)).length]));
  const counts = Object.values(hits);
  const top = Math.max(...counts);
  const source = top && new Set(counts).size > 1 ? Object.keys(hits).find((key) => hits[key] === top) ?? null : null;
  const suggestions = {} as Record<Entity, Mapping>;
  const guessed = {} as Record<Entity, string[]>;
  for (const entity of ENTITIES) {
    suggestions[entity] = assign(entity, table.headers);
    guessed[entity] = byContent(table, entity, suggestions[entity]);
  }
  return { entity: chooseEntity(suggestions), source, suggestions, guessed };
}

function titleHits(cells: (string | null)[]): number {
  let hits = 0;
  for (const cell of cells) {
    const title = plain(cell ?? "");
    if (title && ENTITIES.some((entity) => SETUP_FIELDS[entity].some((item) => score(entity, item, title)))) hits += 1;
  }
  return hits;
}

// -------------------------
// Reading the file
// -------------------------

function toTable(kind: Table["kind"], raw: Row[], sheet: string | null = null): Table {
  const first = raw.slice(0, 30);
  const hits = first.map(([, cells]) => titleHits(cells.slice(0, MAX_COLUMNS)));
  const best = Math.max(0, ...hits);
  let start: number | null = best >= 2 ? hits.indexOf(best) : null;
  if (start === null) {
    const widest = Math.max(0, ...first.map(([, cells]) => cells.filter(Boolean).length));
    const found = first.findIndex(([, cells]) => {
      const filled = cells.filter(Boolean).length;
      return filled >= Math.min(2, widest) && filled > 0;
    });
    start = found >= 0 ? found : null;
  }
  if (start === null) throw new Fail(422, NO_COLUMNS);
  const headerCells = [...(raw[start]?.[1] ?? [])].slice(0, MAX_COLUMNS);
  let last = -1;
  for (const [, cells] of raw.slice(start)) {
    cells.slice(0, MAX_COLUMNS).forEach((cell, index) => {
      if (cell) last = Math.max(last, index);
    });
  }
  const padded = [...headerCells.slice(0, last + 1), ...Array<null>(Math.max(0, last + 1 - headerCells.length)).fill(null)];
  const seen = new Map<string, number>();
  const headers = padded.map((cell, index) => {
    let name = (cell ?? "").trim().replace(/^\ufeff+/, "") || `Kolumn ${index + 1}`;
    const count = (seen.get(name.toUpperCase()) ?? 0) + 1;
    seen.set(name.toUpperCase(), count);
    if (count > 1) name = `${name} (${count})`;
    return name;
  });
  const width = headers.length;
  const rows: Row[] = [];
  for (const [line, cells] of raw.slice(start + 1)) {
    const row = [...cells.slice(0, width), ...Array<null>(Math.max(0, width - cells.length)).fill(null)];
    if (row.some(Boolean)) rows.push([line, row]);
  }
  if (rows.length > MAX_ROWS) throw new Fail(422, TOO_MANY_ROWS);
  return { kind, headers, rows, sheet };
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function delimiterOf(text: string): string {
  const lines = text.split(/\r\n|\r|\n/).slice(0, 20).filter((line) => line.trim());
  let best = ";";
  let bestScore = -1;
  for (const candidate of [";", "\t", ",", "|"]) {
    const counts = lines.map((line) => line.split(candidate).length - 1);
    if (!counts.length || counts[0] === 0) continue;
    const tally = new Map<number, number>();
    for (const count of counts) tally.set(count, (tally.get(count) ?? 0) + 1);
    // Counter.most_common(1): the highest tally, the first seen on a tie.
    let common: [number, number] = [0, 0];
    for (const [count, times] of tally) if (times > common[1]) common = [count, times];
    const value = common[1] * 100 + common[0];
    if (value > bestScore) {
      best = candidate;
      bestScore = value;
    }
  }
  return best;
}

function readText(bytes: Uint8Array): Table {
  const text = decodeText(bytes);
  if (text.includes("\x00")) throw new Fail(422, UNREADABLE);
  const parsed = parseCsv(text, delimiterOf(text));
  if (parsed === null) throw new Fail(422, UNREADABLE);
  if (parsed.length > MAX_ROWS + 31) throw new Fail(422, TOO_MANY_ROWS);
  const raw: Row[] = parsed.map(({ cells, line }) => [line, cells.map((cell) => cell.trim() || null)]);
  if (!raw.length) throw new Fail(422, NO_COLUMNS);
  return toTable("csv", raw);
}

// An .xlsx file: a zip of XML files.
async function unzip(bytes: Uint8Array): Promise<Map<string, () => Promise<Uint8Array>>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 22 - 65_535); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Fail(422, UNREADABLE);
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const files = new Map<string, () => Promise<Uint8Array>>();
  let unpacked = 0;
  for (let entry = 0; entry < count; entry += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Fail(422, UNREADABLE);
    const method = view.getUint16(offset + 10, true);
    const packed = view.getUint32(offset + 20, true);
    unpacked += view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extra = view.getUint16(offset + 30, true);
    const comment = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extra + comment;
    files.set(name, async () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.slice(start, start + packed);
      if (method === 0) return data;
      if (method !== 8) throw new Fail(422, UNREADABLE);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    });
  }
  if (unpacked > MAX_UNPACKED_BYTES) throw new Fail(413, FILE_TOO_LARGE);
  return files;
}

function xml(bytes: Uint8Array): Document {
  const document = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
  if (document.getElementsByTagName("parsererror").length) throw new Fail(422, UNREADABLE);
  return document;
}

const all = (node: Document | Element, name: string) => [...node.getElementsByTagNameNS("*", name)];
const relId = (element: Element) =>
  element.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? element.getAttribute("r:id");

// Excel's built-in date formats and custom ones that show a day, month or year.
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function columnIndex(reference: string): number {
  let index = 0;
  for (const char of reference.replace(/\d+$/, "").toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

function numberText(value: string, isDate: boolean): string | null {
  const number = Number(value);
  if (!Number.isFinite(number)) return value.trim() || null;
  if (isDate) {
    const days = Math.floor(number);
    return new Date(Date.UTC(1899, 11, 30) + days * 86_400_000).toISOString().slice(0, 10);
  }
  return String(number);
}

async function readXlsx(bytes: Uint8Array): Promise<Table> {
  let files: Map<string, () => Promise<Uint8Array>>;
  try {
    files = await unzip(bytes);
  } catch (error) {
    if (error instanceof Fail) throw error;
    throw new Fail(422, UNREADABLE);
  }
  try {
    const read = async (name: string) => {
      const file = files.get(name);
      return file ? xml(await file()) : null;
    };
    const workbook = await read("xl/workbook.xml");
    if (!workbook) throw new Fail(422, UNREADABLE);
    const rels = await read("xl/_rels/workbook.xml.rels");
    const targets = new Map(rels ? all(rels, "Relationship").map((item) => [item.getAttribute("Id"), item.getAttribute("Target") ?? ""]) : []);
    const strings = await read("xl/sharedStrings.xml");
    const shared = strings ? all(strings, "si").map((item) => all(item, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent ?? "").join("")) : [];
    const styles = await read("xl/styles.xml");
    const dateFormats = new Set(DATE_FORMATS);
    const xfs: number[] = [];
    if (styles) {
      for (const format of all(styles, "numFmt")) {
        const code = (format.getAttribute("formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "").toLowerCase();
        if (/[dmy]/.test(code) && !/[hs]/.test(code.replace(/mm(?=:)/g, ""))) dateFormats.add(Number(format.getAttribute("numFmtId")));
      }
      const cellXfs = all(styles, "cellXfs")[0];
      if (cellXfs) for (const xf of all(cellXfs, "xf")) xfs.push(Number(xf.getAttribute("numFmtId") ?? 0));
    }
    for (const sheet of all(workbook, "sheet")) {
      const target = targets.get(relId(sheet)) ?? "";
      const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
      const document = await read(path);
      if (!document) continue;
      const raw: Row[] = [];
      let next = 1;
      for (const row of all(document, "row")) {
        const line = Number(row.getAttribute("r") ?? next);
        if (line > MAX_ROWS + 31) throw new Fail(422, TOO_MANY_ROWS);
        while (next < line) raw.push([next++, []]);
        const cells: (string | null)[] = [];
        let column = 0;
        for (const cell of all(row, "c")) {
          const reference = cell.getAttribute("r");
          column = reference ? columnIndex(reference) : column;
          if (column >= MAX_COLUMNS) break;
          const type = cell.getAttribute("t") ?? "n";
          const value = all(cell, "v")[0]?.textContent ?? null;
          let text: string | null = null;
          if (type === "s") text = value === null ? null : shared[Number(value)] ?? null;
          else if (type === "inlineStr") text = all(cell, "t").map((t) => t.textContent ?? "").join("");
          else if (type === "b") text = value === null ? null : value === "1" ? "1" : "0";
          else if (type === "n" && value !== null) text = numberText(value, dateFormats.has(xfs[Number(cell.getAttribute("s") ?? 0)] ?? 0));
          else text = value;
          while (cells.length < column) cells.push(null);
          cells[column] = text === null ? null : text.trim() || null;
          column += 1;
        }
        raw.push([line, cells]);
        next = line + 1;
      }
      if (raw.some(([, cells]) => cells.some(Boolean))) return toTable("xlsx", raw, sheet.getAttribute("name"));
    }
  } catch (error) {
    if (error instanceof Fail) throw error;
    throw new Fail(422, UNREADABLE);
  }
  throw new Fail(422, NO_COLUMNS);
}

async function readTable(bytes: Uint8Array): Promise<Table> {
  if (bytes.length > MAX_FILE_BYTES) throw new Fail(413, FILE_TOO_LARGE);
  if (!new TextDecoder("latin1").decode(bytes).trim()) throw new Fail(422, NO_COLUMNS);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return readXlsx(bytes);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new Fail(422, OLD_EXCEL);
  return readText(bytes);
}

export async function describe(bytes: Uint8Array, allowed: Entity[]) {
  const table = await readTable(bytes);
  const result = {
    kind: table.kind,
    sheet: table.sheet,
    headers: table.headers,
    sample: table.rows.slice(0, SAMPLE_ROWS).map(([, cells]) => cells),
    rows: table.rows.length,
    ...recognise(table),
  };
  if (!allowed.includes(result.entity) && allowed[0]) result.entity = allowed[0];
  return result;
}

export function fieldNames() {
  return Object.fromEntries(ENTITIES.map((entity) => [entity, SETUP_FIELDS[entity].map((item) => ({ name: item.field.name, required: item.required }))]));
}

// -------------------------
// Values
// -------------------------

const CONFIG = { ...defaultConfig(), decimal_separator: "." };
const SUFFIX = /\s*(kr|sek|:-|%|st|pcs)\.?$/i;

function numberOf(text: string): string {
  let cleaned = text.trim().replace(SUFFIX, "").replace(/[ \u00a0\u202f']/g, "");
  if (cleaned.includes(",") && cleaned.includes(".")) {
    cleaned = cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".") ? cleaned.replaceAll(".", "").replace(",", ".") : cleaned.replaceAll(",", "");
  } else if ((cleaned.match(/,/g) ?? []).length === 1) {
    cleaned = cleaned.replace(",", ".");
  }
  return cleaned;
}

type Problem = { code: string; row?: number; field?: string; column?: string; value?: string };
type Values = Record<string, string | number>;

function readRows(table: Table, entity: Entity, mapping: Record<string, string>, problems: Problem[]): [number, Values][] {
  const fields = new Map(SETUP_FIELDS[entity].map((item) => [item.field.name, item.field]));
  const positions = Object.entries(mapping).map(([name, column]) => [name, table.headers.indexOf(column)] as const);
  return table.rows.map(([line, cells]) => {
    const values: Values = {};
    for (const [name, index] of positions) {
      const text = cells[index];
      if (text === null || text === undefined) continue;
      const field = fields.get(name) as Field;
      try {
        values[name] = readValue(field, field.kind === "text" || field.kind === "email" ? text : numberOf(text), CONFIG);
      } catch (error) {
        if (!(error instanceof ValueProblem)) throw error;
        problems.push({ code: error.message, row: line, field: name, column: mapping[name], value: text.slice(0, 100) });
      }
    }
    return [line, values];
  });
}

function checkMapping(table: Table, entity: Entity, mapping: Mapping): Record<string, string> {
  const fields = new Map(SETUP_FIELDS[entity].map((item) => [item.field.name, item]));
  const chosen: Record<string, string> = {};
  const used = new Set<string>();
  for (const [name, column] of Object.entries(mapping)) {
    if (!fields.has(name)) throw new Fail(422, `Unknown field '${name}'`);
    if (!column) continue;
    if (!table.headers.includes(column)) throw new Fail(422, `The column '${column}' is not in the file`);
    if (used.has(column)) throw new Fail(422, `The column '${column}' is chosen for two fields`);
    used.add(column);
    chosen[name] = column;
  }
  for (const [name, item] of fields) {
    if (item.required && !(name in chosen)) throw new Fail(422, `Choose a column for '${name}'`);
  }
  if (entity === "machines") {
    if (!("model" in chosen) && !("make" in chosen)) throw new Fail(422, "Choose a column for one of 'model', 'make'");
    if (!("customer_number" in chosen) && !("customer_name" in chosen)) {
      throw new Fail(422, "Choose a column for one of 'customer_number', 'customer_name'");
    }
  }
  return chosen;
}

function logged(value: unknown, name = ""): unknown {
  if (typeof value === "number" && name !== "year") return value.toFixed(2);
  return value;
}

function change(current: unknown, next: unknown, name: string) {
  return current === next || (current ?? null) === (next ?? null) ? null : { from: logged(current, name), to: logged(next, name) };
}

const key = (value: string) => normalized(value);

// -------------------------
// Plans
// -------------------------

type Plan = {
  row: number; action: string; key: string; name: string; owner?: string; fields: Record<string, unknown>;
  target?: Customer | Machine | Part | null; values: Values; quantity?: number; minLevel?: number; ownerRef?: Customer | null; newOwner?: string | null;
};

function joinAddress(values: Values) {
  const town = [values.postal_code, values.city].filter(Boolean).join(" ");
  delete values.postal_code;
  delete values.city;
  if (town) {
    const street = values.address as string | undefined;
    const joined = street && !street.includes(town) ? `${street}, ${town}` : street || town;
    values.address = joined.slice(0, 255);
  }
}

function customerIndex(state: State) {
  const byNumber = new Map(state.customers.filter((item) => item.customer_number).map((item) => [key(item.customer_number as string), item]));
  const byName = new Map<string, Customer[]>();
  for (const item of [...state.customers].sort((a, b) => a.id.localeCompare(b.id))) {
    byName.set(key(item.name), [...(byName.get(key(item.name)) ?? []), item]);
  }
  return { byNumber, byName };
}

function planCustomers(state: State, rows: [number, Values][], problems: Problem[]): Plan[] {
  for (const [, values] of rows) joinAddress(values);
  const { byNumber, byName } = customerIndex(state);
  const plan: Plan[] = [];
  const seen = new Set<string>();
  const claimed = new Set<string>();
  for (const [row, values] of rows) {
    if (!("name" in values)) {
      problems.push({ code: "required", row, field: "name" });
      continue;
    }
    const number = values.customer_number as string | undefined;
    const name = String(values.name);
    const seenKey = number ? `number ${key(number)}` : `name ${key(name)}`;
    if (seen.has(seenKey)) {
      problems.push({ code: "duplicate_key", row, field: number ? "customer_number" : "name", value: number || name });
      continue;
    }
    seen.add(seenKey);
    let customer = number ? byNumber.get(key(number)) ?? null : null;
    let action = "updated";
    if (!customer) {
      const candidates = (byName.get(key(name)) ?? []).filter((item) => !claimed.has(item.id) && (!number || !item.customer_number));
      if (candidates.length === 1) {
        customer = candidates[0] as Customer;
        action = number ? "linked" : "updated";
      }
    }
    if (!customer) {
      plan.push({ row, action: "created", key: number ?? "", name, fields: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { from: null, to: logged(value) }])), target: null, values });
      continue;
    }
    claimed.add(customer.id);
    const fields: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(values)) {
      const item = change((customer as Record<string, unknown>)[field], value, field);
      if (item) fields[field] = item;
    }
    plan.push({ row, action: Object.keys(fields).length ? action : "unchanged", key: number ?? "", name, fields, target: customer, values });
  }
  return plan;
}

function newCustomer(values: Values): Customer {
  return {
    id: newId(), name: String(values.name), customer_number: (values.customer_number as string) ?? null, phone: (values.phone as string) ?? null,
    address: (values.address as string) ?? null, email: (values.email as string) ?? null, org_number: (values.org_number as string) ?? null,
    hourly_rate: (values.hourly_rate as number) ?? null, parts_discount_percent: (values.parts_discount_percent as number) ?? 0,
    terms: (values.terms as string) ?? null, archived_at: null, archived_by: null, created_at: nowIso(),
  };
}

function applyCustomers(state: State, plan: Plan[]) {
  for (const item of plan) {
    if (item.action === "created") state.customers.push(newCustomer(item.values));
    else if (item.action === "updated" || item.action === "linked") {
      for (const field of Object.keys(item.fields)) (item.target as Record<string, unknown>)[field] = item.values[field];
    }
  }
}

function machineValues(values: Values) {
  const make = values.make as string | undefined;
  delete values.make;
  const model = values.model as string | undefined;
  if (make && (!model || !model.toLowerCase().startsWith(make.toLowerCase()))) values.model = model ? `${make} ${model}`.trim() : make;
  if (values.model) values.model = String(values.model).slice(0, 255);
  const serial = values.serial_number as string | undefined;
  delete values.serial_number;
  if (serial) {
    const note = `Serienr: ${serial}`;
    values.notes = values.notes ? `${values.notes}\n${note}` : note;
  }
}

function* nextNumbers(existing: string[]) {
  let highest = 1000;
  for (const number of existing) {
    const match = /^MK-?(\d{1,9})$/i.exec(number.trim());
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  for (;;) {
    highest += 1;
    yield `MK-${highest}`;
  }
}

type NewOwner = { name: string; customer_number: string | null; rows: number[]; key: string };

function planMachines(state: State, rows: [number, Values][], problems: Problem[]): [Plan[], NewOwner[]] {
  for (const [, values] of rows) machineValues(values);
  const { byNumber, byName } = customerIndex(state);
  const machines = [...state.machines].sort((a, b) => a.id.localeCompare(b.id));
  const byMachineNumber = new Map(machines.map((machine) => [machine.machine_number.toUpperCase(), machine]));
  const byRegistration = new Map(machines.filter((machine) => machine.registration_number).map((machine) => [plain(machine.registration_number as string), machine]));
  const byOwnerModel = new Map(machines.map((machine) => [`${machine.customer_id} ${machine.model.trim().toUpperCase()}`, machine]));
  const numbers = nextNumbers(machines.map((machine) => machine.machine_number));
  const newOwners = new Map<string, NewOwner>();
  const plan: Plan[] = [];
  const seen = new Set<string>();
  for (const [row, values] of rows) {
    if (!values.model) {
      problems.push({ code: "required", row, field: "model" });
      continue;
    }
    const year = values.year as number | undefined;
    if (year !== undefined) {
      if (!Number.isInteger(year) || year < 1900 || year > 2100) {
        problems.push({ code: "invalid_year", row, field: "year", value: String(year) });
        continue;
      }
    }
    const number = values.customer_number as string | undefined;
    const name = values.customer_name as string | undefined;
    delete values.customer_number;
    delete values.customer_name;
    if (!number && !name) {
      problems.push({ code: "required", row, field: "customer_name" });
      continue;
    }
    let owner: Customer | null = number ? byNumber.get(key(number)) ?? null : null;
    if (!owner && name) {
      let candidates = byName.get(key(name)) ?? [];
      if (number) candidates = candidates.filter((item) => !item.customer_number);
      owner = candidates.length === 1 ? (candidates[0] as Customer) : null;
    }
    let ownerKey: string | null = null;
    if (!owner) {
      if (!name) {
        problems.push({ code: "unknown_customer", row, field: "customer_number", value: number });
        continue;
      }
      ownerKey = number ? `number ${key(number)}` : `name ${key(name)}`;
      const entry = newOwners.get(ownerKey) ?? { name, customer_number: number ?? null, rows: [], key: ownerKey };
      entry.rows.push(row);
      newOwners.set(ownerKey, entry);
    }
    const given = values.machine_number as string | undefined;
    if (given && seen.has(given.toUpperCase())) {
      problems.push({ code: "duplicate_key", row, field: "machine_number", value: given });
      continue;
    }
    let machine = given ? byMachineNumber.get(given.toUpperCase()) ?? null : null;
    const registration = values.registration_number as string | undefined;
    if (!machine && !given && registration) machine = byRegistration.get(plain(registration)) ?? null;
    if (!machine && !given && owner) machine = byOwnerModel.get(`${owner.id} ${String(values.model).trim().toUpperCase()}`) ?? null;
    if (machine && seen.has(machine.id)) {
      problems.push({ code: "duplicate_key", row, field: "machine_number", value: given || registration || String(values.model) });
      continue;
    }
    if (machine) {
      seen.add(machine.id);
      if (owner && owner.id !== machine.customer_id) values.customer_id = owner.id;
      const fields: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(values)) {
        const item = change((machine as Record<string, unknown>)[field], value, field);
        if (item) fields[field] = item;
      }
      if (!owner) fields.customer_id = { from: null, to: name };
      plan.push({ row, action: Object.keys(fields).length ? "updated" : "unchanged", key: machine.machine_number, name: String(values.model), fields, target: machine, values, ownerRef: owner, newOwner: ownerKey });
      continue;
    }
    if (given) {
      seen.add(given.toUpperCase());
    } else {
      let next = numbers.next().value as string;
      while (byMachineNumber.has(next.toUpperCase()) || seen.has(next.toUpperCase())) next = numbers.next().value as string;
      values.machine_number = next;
      seen.add(next.toUpperCase());
    }
    plan.push({
      row, action: "created", key: String(values.machine_number), name: String(values.model),
      fields: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { from: null, to: logged(value, field) }])),
      owner: owner ? owner.name : name, target: null, values, ownerRef: owner, newOwner: ownerKey,
    });
  }
  return [plan, [...newOwners.values()]];
}

function applyMachines(state: State, plan: Plan[], owners: NewOwner[]) {
  const created = new Map<string, Customer>();
  for (const owner of owners) {
    const customer = newCustomer({ name: owner.name, ...(owner.customer_number ? { customer_number: owner.customer_number } : {}) });
    state.customers.push(customer);
    created.set(owner.key, customer);
  }
  for (const item of plan) {
    const owner = item.ownerRef ?? (item.newOwner ? created.get(item.newOwner) : undefined);
    if (!owner) continue;
    const { customer_id: _ignored, ...values } = item.values;
    if (item.action === "created") {
      state.machines.push({
        id: newId(), machine_number: String(values.machine_number), model: String(values.model), registration_number: (values.registration_number as string) ?? null,
        year: (values.year as number) ?? null, customer_id: owner.id, notes: (values.notes as string) ?? null, archived_at: null, archived_by: null, created_at: nowIso(),
      });
    } else if (item.action === "updated") {
      const machine = item.target as Machine;
      Object.assign(machine, values);
      machine.customer_id = owner.id;
    }
  }
}

function planParts(state: State, rows: [number, Values][], problems: Problem[]): [Plan[], { opening: number; kept: number }] {
  const plan: Plan[] = [];
  const seen = new Set<string>();
  for (const [row, values] of rows) {
    const quantity = values.quantity as number | undefined;
    const minimum = values.min_level as number | undefined;
    delete values.quantity;
    delete values.min_level;
    if (!("article_number" in values)) {
      problems.push({ code: "required", row, field: "article_number" });
      continue;
    }
    const number = String(values.article_number);
    if (seen.has(key(number))) {
      problems.push({ code: "duplicate_key", row, field: "article_number", value: number });
      continue;
    }
    seen.add(key(number));
    const found = state.partNumbers.find((item) => !item.retired_at && key(item.number) === key(number));
    const part = found ? state.parts.find((item) => item.id === found.part_id) ?? null : null;
    if (!part) {
      if (state.barcodes.some((item) => key(item.code) === key(number))) {
        problems.push({ code: "number_is_barcode", row, field: "article_number", value: number });
        continue;
      }
      if (!("name" in values)) {
        problems.push({ code: "required_for_new", row, field: "name" });
        continue;
      }
      const unit = String(values.unit ?? "st");
      const created: Values = { unit, unit_price: 0, ...values };
      const fields: Record<string, unknown> = Object.fromEntries(Object.entries(created).map(([field, value]) => [field, { from: null, to: logged(value) }]));
      fields.whole_units = { from: null, to: !CONFIG.decimal_units.includes(unit.toLowerCase()) };
      plan.push({ row, action: "created", key: number, name: String(values.name), fields, target: null, values: created, quantity, minLevel: minimum });
      continue;
    }
    const fields: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(values)) {
      if (field === "article_number") continue;
      const item = change((part as Record<string, unknown>)[field], value, field);
      if (item) fields[field] = item;
    }
    plan.push({ row, action: Object.keys(fields).length ? "updated" : "unchanged", key: number, name: String(values.name ?? part.name), fields, target: part, values, quantity, minLevel: minimum });
  }
  const balances = { opening: 0, kept: 0 };
  for (const item of plan) {
    const part = item.target as Part | null;
    const whole = item.action === "created" ? (item.fields.whole_units as { to: boolean }).to : part?.whole_units;
    const { quantity, minLevel: minimum } = item;
    item.minLevel = undefined;
    item.quantity = undefined;
    for (const [name, value] of [["quantity", quantity], ["min_level", minimum]] as const) {
      if (value === undefined) continue;
      if (value < 0) problems.push({ code: "negative", row: item.row, field: name, value: String(logged(value)) });
      else if (whole && !Number.isInteger(value)) problems.push({ code: "not_whole", row: item.row, field: name, value: String(logged(value)) });
    }
    if (minimum !== undefined && minimum >= 0) {
      const current = part?.min_level ?? null;
      const maximum = part?.max_level ?? null;
      if (maximum !== null && minimum > maximum) {
        problems.push({ code: "over_max_level", row: item.row, field: "min_level", value: String(logged(minimum)) });
      } else if (current !== minimum) {
        item.fields.min_level = { from: logged(current), to: logged(minimum) };
        item.minLevel = minimum;
        if (item.action === "unchanged") item.action = "updated";
      }
    }
    if (quantity) {
      if (item.action === "created") {
        if (quantity > 0) {
          item.fields.quantity = { from: null, to: logged(quantity) };
          item.quantity = quantity;
          balances.opening += 1;
        }
      } else {
        balances.kept += 1;
      }
    }
  }
  return [plan, balances];
}

function applyParts(state: State, userId: string, plan: Plan[]) {
  for (const item of plan) {
    if (item.action === "created") {
      const unit = String(item.values.unit);
      const part: Part = {
        id: newId(), article_number: String(item.values.article_number), name: String(item.values.name), description: (item.values.description as string) ?? null,
        unit, whole_units: !CONFIG.decimal_units.includes(unit.toLowerCase()), unit_price: Number(item.values.unit_price),
        purchase_price: (item.values.purchase_price as number) ?? null, min_level: item.minLevel ?? null, max_level: null, supplier_id: null,
        supplier_article_number: null, lead_time_days: null, default_location_id: null, tracking: "none", tracks_best_before: false,
        image: null, image_file: null, created_at: nowIso(),
      };
      state.parts.push(part);
      state.sequence += 1;
      state.partNumbers.push({
        id: newId(), sequence: state.sequence, part_id: part.id, number: part.article_number, kind: "primary", note: null,
        created_by: userId, created_at: part.created_at, retired_at: null, retired_by: null,
      });
      if (item.quantity) post(state, { part_id: part.id, location_id: defaultLocation(state).id, kind: "opening_balance", quantity: item.quantity, user_id: userId });
    } else if (item.action === "updated") {
      const part = item.target as Part;
      for (const name of Object.keys(item.fields)) {
        if (name === "min_level") {
          part.min_level = item.minLevel ?? part.min_level;
          continue;
        }
        if (name === "unit_price" || name === "purchase_price") {
          record(state, "part.price_changed", userId, "part", part.id, {
            article_number: part.article_number, price: name === "unit_price" ? "sales" : "purchase",
            from: logged((part as Record<string, unknown>)[name]), to: logged(item.values[name]), setup_import: true,
          });
        }
        (part as Record<string, unknown>)[name] = item.values[name];
      }
    }
  }
}

// -------------------------
// Check and save
// -------------------------

export async function run(state: State, userId: string, entity: string, bytes: Uint8Array, mapping: Mapping, save: boolean, fileName: string) {
  const table = await readTable(bytes);
  const chosen = checkMapping(table, entity as Entity, mapping);
  const problems: Problem[] = [];
  const rows = readRows(table, entity as Entity, chosen, problems);
  let plan: Plan[];
  let balances = { opening: 0, kept: 0 };
  let owners: NewOwner[] = [];
  if (entity === "parts") [plan, balances] = planParts(state, rows, problems);
  else if (entity === "customers") plan = planCustomers(state, rows, problems);
  else [plan, owners] = planMachines(state, rows, problems);
  const count = (action: string) => plan.filter((item) => item.action === action).length;
  problems.sort((a, b) => (a.row ?? 0) - (b.row ?? 0) || (a.field ?? "").localeCompare(b.field ?? ""));
  const result = {
    entity,
    rows: table.rows.length,
    created: count("created"),
    updated: count("updated") + count("linked"),
    unchanged: count("unchanged"),
    errors: problems.length,
    problems: problems.slice(0, MAX_PROBLEMS).map((problem) => Object.fromEntries(Object.entries(problem).filter(([, value]) => value !== undefined && value !== null))),
    examples: plan
      .filter((item) => item.action !== "unchanged")
      .slice(0, MAX_EXAMPLES)
      .map((item) => ({ row: item.row, action: item.action, key: item.key, name: item.name, fields: item.fields, ...(item.owner !== undefined ? { owner: item.owner } : {}) })),
    new_customers: owners.map((owner) => owner.name).slice(0, MAX_EXAMPLES),
    opening_balances: balances.opening,
    balances_kept: balances.kept,
    saved: false,
  };
  if (!save || problems.length) return result;
  if (entity === "parts") applyParts(state, userId, plan);
  else if (entity === "customers") applyCustomers(state, plan);
  else applyMachines(state, plan, owners);
  record(state, "setup_import.saved", userId, "setup_import", null, {
    entity, file_name: fileName.slice(0, 255), rows: result.rows, created: result.created, updated: result.updated,
    new_customers: owners.length, opening_balances: result.opening_balances,
  });
  result.saved = true;
  return result;
}
