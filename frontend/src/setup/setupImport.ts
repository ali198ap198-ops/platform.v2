// "Lägg upp lagret": the labels, rules and texts of the page that reads a
// company's own lists (articles with balances, customers, machines) into
// the app. Pure, so tests/setupImport.test.ts can check it. The backend is
// backend/app/workshop/setup_import.py.

export type SetupEntity = "parts" | "customers" | "machines";

export const SETUP_ENTITIES: SetupEntity[] = ["parts", "customers", "machines"];

export type Mapping = Record<string, string | null>;

export type FileDescription = {
  kind: "xlsx" | "csv";
  sheet: string | null;
  headers: string[];
  sample: (string | null)[][];
  rows: number;
  entity: SetupEntity;
  // The system that wrote the file, when its column titles tell.
  source: "winbas" | "pyramid" | null;
  suggestions: Record<SetupEntity, Mapping>;
  // Fields whose column was guessed from its values, not its title.
  guessed: Record<SetupEntity, string[]>;
};

export type SetupProblem = { code: string; row?: number; field?: string; column?: string; value?: string };

export type SetupChange = {
  row: number;
  action: "created" | "updated" | "linked";
  key: string;
  name: string;
  owner?: string;
  fields: Record<string, { from: unknown; to: unknown }>;
};

export type SetupResult = {
  entity: SetupEntity;
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: number;
  problems: SetupProblem[];
  examples: SetupChange[];
  new_customers: string[];
  opening_balances: number;
  balances_kept: number;
  saved: boolean;
};

export type SetupField = { name: string; label: string; hint?: string; required?: boolean };

export const ENTITY_LABELS: Record<SetupEntity, { title: string; short: string; noun: [string, string] }> = {
  parts: { title: "Artiklar och lagersaldo", short: "Artiklar", noun: ["artikel", "artiklar"] },
  customers: { title: "Kunder", short: "Kunder", noun: ["kund", "kunder"] },
  machines: { title: "Maskiner", short: "Maskiner", noun: ["maskin", "maskiner"] },
};

export const ENTITY_HINTS: Record<SetupEntity, string> = {
  parts:
    "Artikelnummer och benämning räcker. Saldo blir startsaldo på huvudlagret för nya artiklar; artiklar som redan finns behåller sitt saldo.",
  customers:
    "Namn räcker. Med kundnummer hittas kunden igen nästa gång. Adress, postnummer och ort slås ihop till en adress.",
  machines:
    "Modell och ägare räcker. Ägaren hittas på kundnummer eller namn; finns den inte läggs den till som ny kund. Maskiner utan nummer får nästa lediga MK-nummer.",
};

// The fields in the order the page shows them, the backend's order.
export const SETUP_FIELDS: Record<SetupEntity, SetupField[]> = {
  parts: [
    { name: "article_number", label: "Artikelnummer", required: true },
    { name: "name", label: "Benämning", hint: "Behövs för nya artiklar" },
    { name: "description", label: "Beskrivning" },
    { name: "unit", label: "Enhet", hint: "Tomt blir st" },
    { name: "unit_price", label: "Pris (utpris)" },
    { name: "purchase_price", label: "Inpris" },
    { name: "quantity", label: "Saldo", hint: "Startsaldo för nya artiklar" },
    { name: "min_level", label: "Beställningspunkt" },
  ],
  customers: [
    { name: "customer_number", label: "Kundnummer" },
    { name: "name", label: "Namn", required: true },
    { name: "org_number", label: "Organisationsnummer" },
    { name: "address", label: "Adress" },
    { name: "postal_code", label: "Postnummer" },
    { name: "city", label: "Ort" },
    { name: "phone", label: "Telefon" },
    { name: "email", label: "E-post" },
    { name: "hourly_rate", label: "Timpris" },
    { name: "parts_discount_percent", label: "Rabatt på delar (%)" },
    { name: "terms", label: "Betalningsvillkor" },
  ],
  machines: [
    { name: "machine_number", label: "MK-nummer", hint: "Tomt: nästa lediga" },
    { name: "make", label: "Fabrikat" },
    { name: "model", label: "Modell", hint: "Modell eller fabrikat behövs" },
    { name: "registration_number", label: "Registreringsnummer" },
    { name: "serial_number", label: "Serienummer", hint: "Sparas i anteckningen" },
    { name: "year", label: "Årsmodell" },
    { name: "notes", label: "Anteckning" },
    { name: "customer_number", label: "Ägarens kundnummer" },
    { name: "customer_name", label: "Ägare (kundnamn)", hint: "Kundnummer eller namn behövs" },
  ],
};

/** One line on what the app recognised in the file, or "" when nothing
 * was chosen for the user. */
export function recognisedText(description: FileDescription, entity: SetupEntity): string {
  const chosen = Object.values(description.suggestions[entity] ?? {}).filter(Boolean).length;
  if (chosen === 0) return "";
  const system = description.source === "winbas" ? "Winbas" : description.source === "pyramid" ? "Pyramid" : "";
  const columns = chosen === 1 ? "1 kolumn" : `${chosen} kolumner`;
  return system
    ? `Filen känns igen som en export från ${system}. ${columns} är redan valda, kolla dem och gå vidare.`
    : `${columns} är redan valda utifrån rubrikerna och innehållet. Kolla dem och gå vidare.`;
}

/** Whether the field's column was guessed from its values and is still
 * the one the app picked. */
export function guessedFromValues(description: FileDescription, entity: SetupEntity, field: string, mapping: Mapping): boolean {
  return (description.guessed?.[entity] ?? []).includes(field) && mapping[field] === description.suggestions[entity]?.[field];
}

export function fieldLabel(entity: SetupEntity, name: string | undefined): string {
  return SETUP_FIELDS[entity].find((field) => field.name === name)?.label ?? name ?? "";
}

/** What is missing before the file can be checked; empty when nothing. */
export function mappingProblems(entity: SetupEntity, mapping: Mapping): string[] {
  const chosen = (name: string) => Boolean(mapping[name]);
  const problems: string[] = [];
  for (const field of SETUP_FIELDS[entity]) {
    if (field.required && !chosen(field.name)) problems.push(`Välj vilken kolumn som är ${field.label.toLowerCase()}.`);
  }
  if (entity === "machines") {
    if (!chosen("model") && !chosen("make")) problems.push("Välj vilken kolumn som är modell eller fabrikat.");
    if (!chosen("customer_number") && !chosen("customer_name")) problems.push("Välj vilken kolumn som är ägaren.");
  }
  const used = new Map<string, string[]>();
  for (const field of SETUP_FIELDS[entity]) {
    const column = mapping[field.name];
    if (column) used.set(column, [...(used.get(column) ?? []), field.label]);
  }
  for (const [column, labels] of used) {
    if (labels.length > 1) problems.push(`Kolumnen ${column} är vald för både ${labels.join(" och ")}.`);
  }
  return problems;
}

/** The mapping with only this list's fields, unchosen as null. */
export function cleanMapping(entity: SetupEntity, mapping: Mapping): Mapping {
  return Object.fromEntries(SETUP_FIELDS[entity].map((field) => [field.name, mapping[field.name] || null]));
}

/** The first value of a column in the file's first rows, as an example. */
export function exampleValue(description: FileDescription, column: string | null | undefined): string {
  if (!column) return "";
  const index = description.headers.indexOf(column);
  if (index < 0) return "";
  for (const row of description.sample) {
    const value = row[index];
    if (value) return value;
  }
  return "";
}

function count(n: number, [one, many]: [string, string]): string {
  return `${n.toLocaleString("sv-SE")} ${n === 1 ? one : many}`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** "12 nya artiklar, 3 ändras, 40 är redan som i filen." */
export function resultSummary(result: SetupResult): string {
  const noun = ENTITY_LABELS[result.entity].noun;
  const parts: string[] = [];
  if (result.created)
    parts.push(`${result.created.toLocaleString("sv-SE")} ${plural(result.created, `ny ${noun[0]}`, `nya ${noun[1]}`)}`);
  if (result.updated) parts.push(`${result.updated.toLocaleString("sv-SE")} ändras`);
  if (result.unchanged) parts.push(`${result.unchanged.toLocaleString("sv-SE")} är redan som i filen`);
  if (!parts.length) return "Filen har inga rader att lägga in.";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The extra lines under the summary: balances and new customers. */
export function resultDetails(result: SetupResult): string[] {
  const lines: string[] = [];
  if (result.opening_balances)
    lines.push(`${count(result.opening_balances, ["ny artikel", "nya artiklar"])} får startsaldo på huvudlagret.`);
  if (result.balances_kept)
    lines.push(
      `${count(result.balances_kept, ["artikel", "artiklar"])} finns redan och behåller sitt saldo. Gör en inventering om saldot ska ändras.`,
    );
  if (result.new_customers.length) {
    const names = result.new_customers.slice(0, 5).join(", ");
    const more = result.new_customers.length > 5 ? " med flera" : "";
    lines.push(`${plural(result.new_customers.length, "Ny kund", "Nya kunder")} läggs till som ägare: ${names}${more}.`);
  }
  return lines;
}

const PROBLEMS: Record<string, string> = {
  required: "saknar värde",
  invalid_number: "är inget tal",
  too_many_decimals: "har för många decimaler",
  negative: "får inte vara negativt",
  too_large: "är för stort",
  over_100_percent: "är över 100 %",
  too_long: "är för långt",
  invalid_email: "är ingen giltig e-postadress",
  duplicate_key: "finns redan längre upp i filen",
  number_is_barcode: "är redan en streckkod på en annan artikel",
  invalid_article_number: "innehåller tecken som inte får finnas i ett artikelnummer",
  required_for_new: "behövs för en ny artikel",
  not_whole: "måste vara ett heltal för artiklar i hela enheter (st)",
  over_max_level: "är högre än artikelns maxnivå",
  invalid_year: "är ingen årsmodell (ett år mellan 1900 och 2100)",
  unknown_customer: "är ingen kund; lägg till kundnamnet i filen så skapas kunden",
};

/** One error in Swedish: "Rad 4, Pris (kolumn Utpris): är inget tal: tolv." */
export function problemText(entity: SetupEntity, problem: SetupProblem): string {
  const where = problem.row ? `Rad ${problem.row}` : "Filen";
  const field = problem.field ? `, ${fieldLabel(entity, problem.field)}` : "";
  const column = problem.column && problem.column !== fieldLabel(entity, problem.field) ? ` (kolumn ${problem.column})` : "";
  const message = PROBLEMS[problem.code] ?? problem.code;
  return `${where}${field}${column}: ${message}${problem.value ? `: ${problem.value}` : ""}.`;
}

// Shown in the title of an example row, so not again in its details.
const TITLE_FIELDS = new Set(["article_number", "name", "customer_number", "machine_number", "model"]);

/** A value as the page shows it: numbers the Swedish way (1 290, 35,5). */
export function shownValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "tomt";
  const text = String(value);
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text).toLocaleString("sv-SE", { maximumFractionDigits: 3 });
  return text;
}

/** What changes on one example row, in words, in the page's field order:
 * "Pris (utpris): 100 → 120, Saldo: 9". */
export function changeText(entity: SetupEntity, change: SetupChange): string {
  const shown = SETUP_FIELDS[entity]
    .filter((field) => field.name in change.fields && !(change.action === "created" && TITLE_FIELDS.has(field.name)))
    .map((field) => {
      const value = change.fields[field.name]!;
      const to = shownValue(value.to);
      if (change.action === "created" || value.from === null || value.from === undefined) return `${field.label}: ${to}`;
      return `${field.label}: ${shownValue(value.from)} → ${to}`;
    });
  // Fields shown under another name: the address put together, a new owner.
  if (change.fields.address && !shown.some((line) => line.startsWith("Adress")))
    shown.push(`Adress: ${shownValue(change.fields.address.to)}`);
  if (change.fields.customer_id) shown.push("Ny ägare");
  return shown.join(", ");
}

// Templates for a company without a system to export from: the columns
// the page suggests on its own.
const TEMPLATES: Record<SetupEntity, string[][]> = {
  parts: [
    ["Artikelnr", "Benämning", "Enhet", "Pris", "Inpris", "Saldo", "Beställningspunkt"],
    ["BR-1001", "Bromsskiva fram", "st", "1450", "980", "4", "2"],
    ["OL-1040", "Motorolja 10W-40", "l", "89,50", "55", "60", "20"],
  ],
  customers: [
    ["Kundnr", "Namn", "Orgnr", "Adress", "Postnr", "Ort", "Telefon", "E-post"],
    ["10045", "Ekholms Åkeri AB", "556677-8899", "Industrivägen 4", "745 37", "Enköping", "070-174 06 11", "info@ekholm.se"],
  ],
  machines: [
    ["MK-nr", "Fabrikat", "Modell", "Regnr", "Årsmodell", "Serienr", "Kundnr", "Kund"],
    ["", "Volvo", "L60H", "ABC123", "2018", "", "10045", "Ekholms Åkeri AB"],
  ],
};

/** A template as CSV that Excel opens with Swedish letters (UTF-8 with a
 * byte order mark, semicolons). */
export function templateCsv(entity: SetupEntity): string {
  const cell = (text: string) => (/[;"\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  return `\ufeff${TEMPLATES[entity].map((row) => row.map(cell).join(";")).join("\r\n")}\r\n`;
}

export const TEMPLATE_NAMES: Record<SetupEntity, string> = {
  parts: "mall-artiklar.csv",
  customers: "mall-kunder.csv",
  machines: "mall-maskiner.csv",
};

/** Whether a check still describes what would be saved: same file, list
 * and columns. */
export function checkStillValid(
  checked: { file: File; entity: SetupEntity; mapping: Mapping } | null,
  file: File | null,
  entity: SetupEntity,
  mapping: Mapping,
): boolean {
  if (!checked || checked.file !== file || checked.entity !== entity) return false;
  const now = cleanMapping(entity, mapping);
  const then = cleanMapping(entity, checked.mapping);
  return SETUP_FIELDS[entity].every((field) => now[field.name] === then[field.name]);
}
