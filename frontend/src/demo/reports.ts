// Reports and documents: the stock value list, the report of a stock count
// (CSV or Excel), and the service report and invoice basis as PDF, as
// backend/app/workshop/{reports,documents}.py make them.

import { Fail, TENANT_NAME, type State, localDate, nowIso, qty, money } from "./core.ts";
import { COUNT_TEXT, countDetail } from "./counts.ts";
import { type Column, type FileAnswer, type Kind, type PdfBlock, type Table, localTime, pdf, tableCsv, tablesXlsx } from "./files.ts";
import { orderDetail } from "./orders.ts";
import { paymentTerms, pdfLogo, sellerLines, sellerName } from "./company.ts";
import { plannedParts } from "./refill.ts";
import { pathNames } from "./stock.ts";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV = "text/csv; charset=utf-8";
const TRACKING_TEXT: Record<string, string> = { none: "Ingen", batch: "Batchnummer", serial: "Serienummer" };

function table(name: string, columns: Column[], rows: unknown[][]): Table {
  return { name, columns, rows };
}

export function stockValueFile(state: State, format: string): FileAnswer {
  const paths = pathNames(state);
  const codes = new Map(state.locations.map((location) => [location.id, location.code]));
  const byLocation: unknown[][] = [];
  const perPart = new Map<string, { row: Record<string, unknown>; quantity: number; locations: number; needs: boolean }>();
  const value = (amount: number, price: number | null) => (price === null ? null : money(amount * price));
  const rows = state.balances
    .filter((balance) => balance.quantity !== 0 || balance.needs_count)
    .map((balance) => ({ balance, part: state.parts.find((part) => part.id === balance.part_id) }))
    .filter((row): row is { balance: State["balances"][number]; part: State["parts"][number] } => row.part !== undefined)
    .sort((a, b) => a.part.article_number.toUpperCase().localeCompare(b.part.article_number.toUpperCase()) || (paths.get(a.balance.location_id) ?? "").localeCompare(paths.get(b.balance.location_id) ?? ""));
  for (const { balance, part } of rows) {
    byLocation.push([
      part.article_number, part.name, part.unit, codes.get(balance.location_id) ?? "", paths.get(balance.location_id) ?? "",
      balance.quantity, part.purchase_price, value(balance.quantity, part.purchase_price), part.unit_price,
      value(balance.quantity, part.unit_price), balance.needs_count, TRACKING_TEXT[part.tracking] ?? part.tracking,
    ]);
    const total = perPart.get(part.id) ?? { row: { part }, quantity: 0, locations: 0, needs: false };
    total.quantity = qty(total.quantity + balance.quantity);
    total.locations += 1;
    total.needs = total.needs || balance.needs_count;
    perPart.set(part.id, total);
  }
  const parts = [...perPart.values()].map(({ row, quantity, locations, needs }) => {
    const part = row.part as State["parts"][number];
    return [part.article_number, part.name, part.unit, quantity, locations, part.purchase_price, value(quantity, part.purchase_price), part.unit_price, value(quantity, part.unit_price), needs];
  }).sort((a, b) => String(a[0]).toUpperCase().localeCompare(String(b[0]).toUpperCase()));
  const locationTable = table("Per plats", [
    { title: "Artikelnummer", width: 16 }, { title: "Benämning", width: 32 }, { title: "Enhet", width: 7 }, { title: "Plats", width: 12 },
    { title: "Platsens väg", width: 36 }, { title: "Saldo", kind: "quantity", width: 10 }, { title: "Inköpspris", kind: "money", width: 12 },
    { title: "Lagervärde inköp", kind: "money", width: 16, total: true }, { title: "Försäljningspris", kind: "money", width: 15 },
    { title: "Värde försäljning", kind: "money", width: 16, total: true }, { title: "Flaggad för inventering", kind: "yes_no", width: 12 },
    { title: "Spårning", width: 14 },
  ], byLocation);
  const stamp = localDate(nowIso()) as string;
  if (format === "csv") return { bytes: tableCsv(locationTable), mediaType: CSV, name: `lagervarde-${stamp}.csv` };
  const partTable = table("Per artikel", [
    { title: "Artikelnummer", width: 16 }, { title: "Benämning", width: 32 }, { title: "Enhet", width: 7 },
    { title: "Saldo totalt", kind: "quantity", width: 12 }, { title: "Antal platser", kind: "quantity", width: 12 },
    { title: "Inköpspris", kind: "money", width: 12 }, { title: "Lagervärde inköp", kind: "money", width: 16, total: true },
    { title: "Försäljningspris", kind: "money", width: 15 }, { title: "Värde försäljning", kind: "money", width: 16, total: true },
    { title: "Flaggad för inventering", kind: "yes_no", width: 12 },
  ], parts);
  const sum = (index: number) => money(parts.reduce((total, row) => total + (Number(row[index]) || 0), 0));
  const info: [string, unknown, Kind?][] = [
    ["Rapport", "Lagervärdeslista"],
    ["Företag", TENANT_NAME],
    ["Skapad", nowIso(), "datetime"],
    ["Värdering", "Saldo nu gånger artikelns nuvarande inköpspris, exklusive moms"],
    ["Lagervärde inköp", sum(6), "money"],
    ["Värde till försäljningspris", sum(8), "money"],
    ["Artiklar utan inköpspris (ej värderade)", parts.filter((row) => row[5] === null).length],
    ["Saldon under noll", byLocation.filter((row) => Number(row[5]) < 0).length],
  ];
  return { bytes: tablesXlsx([locationTable, partTable], info), mediaType: XLSX, name: `lagervarde-${stamp}.xlsx` };
}

function fileName(value: string): string {
  const kept = [...value.trim()].map((char) => (/[\p{L}\p{N}]/u.test(char) ? char : "-")).join("").replace(/-+/g, "-");
  return kept.replace(/^-|-$/g, "") || "rapport";
}

export function countFile(state: State, countId: string, userId: string, canApprove: boolean, format: string): FileAnswer {
  const report = countDetail(state, countId, userId, canApprove);
  const lines = table("Rader", [
    { title: "Plats", width: 12 }, { title: "Artikelnummer", width: 16 }, { title: "Benämning", width: 32 }, { title: "Enhet", width: 7 },
    { title: "Batch eller serienummer", width: 18 }, { title: "Bäst före", kind: "date", width: 12 }, { title: "Systemsaldo", kind: "quantity", width: 12 },
    { title: "Räknat", kind: "quantity", width: 10 }, { title: "Differens", kind: "quantity", width: 10 }, { title: "Inköpspris", kind: "money", width: 12 },
    { title: "Värde differens", kind: "money", width: 15, total: true }, { title: "Orsak", width: 16 }, { title: "Notering", width: 30 },
    { title: "Räknat av", width: 28 }, { title: "Senast räknad", kind: "datetime", width: 17 },
  ], report.lines.map((line) => {
    const entries = line.entries.filter((entry) => entry.round === line.round);
    const latest = entries.map((entry) => entry.created_at).sort().pop() ?? null;
    return [
      line.location_code, line.article_number, line.part_name, line.unit, line.lot_number, line.lot_best_before, line.expected,
      line.counted, line.difference, line.purchase_price, line.difference_value, line.reason ? COUNT_TEXT.reason[line.reason] ?? line.reason : null,
      line.note, [...new Set(entries.map((entry) => entry.user_email).filter(Boolean))].sort().join(", "), latest,
    ];
  }));
  const name = `inventering-${fileName(report.name)}`;
  if (format === "csv") return { bytes: tableCsv(lines), mediaType: CSV, name: `${name}.csv` };
  const unknowns = table("Okända varor", [
    { title: "Plats", width: 12 }, { title: "Beskrivning", width: 40 }, { title: "Kod", width: 16 }, { title: "Antal", kind: "quantity", width: 10 },
    { title: "Registrerad av", width: 28 }, { title: "Registrerad", kind: "datetime", width: 17 }, { title: "Beslut", width: 20 }, { title: "Kommentar", width: 30 },
  ], report.unknowns.map((unknown) => [
    unknown.location_code, unknown.description, unknown.code, unknown.quantity, unknown.user_email, unknown.created_at,
    unknown.resolution === "linked" ? "Kopplad till artikel" : unknown.resolution === "dismissed" ? "Avfärdad" : "Öppen", unknown.resolution_comment,
  ]));
  const who = (id: string | null) => state.users.find((user) => user.id === id)?.email ?? "";
  const info: [string, unknown, Kind?][] = [
    ["Rapport", "Inventeringsrapport"], ["Företag", TENANT_NAME], ["Inventering", report.name],
    ["Typ", COUNT_TEXT.kind[report.kind] ?? report.kind], ["Blind räkning", report.blind ? "Ja" : "Nej"],
    ["Status", COUNT_TEXT.status[report.status] ?? report.status], ["Startad", report.created_at, "datetime"], ["Startad av", who(report.created_by)],
  ];
  for (const [label, at, by] of [["Skickad till granskning", report.submitted_at, report.submitted_by], ["Godkänd", report.approved_at, report.approved_by], ["Avbruten", report.cancelled_at, report.cancelled_by]] as const) {
    if (at) info.push([label, at, "datetime"], [`${label} av`, who(by)]);
  }
  info.push(["Rader", report.line_count], ["Räknade rader", report.counted_count], ["Okända varor utan beslut", report.open_unknown_count]);
  if (report.shows_expected) info.push(["Värde differenser (inköpspris)", Number(report.difference_value), "money"]);
  else info.push(["Systemsaldo", "Visas inte under en blind räkning"]);
  info.push(["Rapporten skapad", nowIso(), "datetime"]);
  return { bytes: tablesXlsx([lines, unknowns], info), mediaType: XLSX, name: `${name}.xlsx` };
}

// -------------------------
// PDF documents
// -------------------------

function grouped(value: string): string {
  const [whole = "", decimals] = value.split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = whole.replace("-", "");
  const groups: string[] = [];
  for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end));
  const joined = sign + groups.join(" ");
  return decimals ? `${joined},${decimals}` : joined;
}

const kr = (value: string | number | null) => (value === null ? "–" : `${grouped(Number(value).toFixed(2))} kr`);
const amount = (value: string | number, unit = "") => {
  const shown = grouped(String(qty(Number(value))));
  return unit ? `${shown} ${unit}` : shown;
};
const day = (iso: string | null) => (iso ? (localDate(iso) as string) : "–");
const at = (iso: string | null) => (iso ? localTime(iso) : "–");
const STATUS_TEXT: Record<string, string> = { open: "Ny", in_progress: "Pågår", paused: "Pausad", completed: "Klar", invoiced: "Fakturerad" };
const CHARGE_TEXT: Record<string, string> = { travel_time: "Restid", callout: "Framkörning", mileage: "Milersättning" };
const PHOTO_TEXT: Record<string, string> = { damage: "Skada", nameplate: "Typskylt", finished: "Färdigt arbete", other: "Övrigt" };

type Detail = ReturnType<typeof orderDetail>;

function customerLines(name: string | null, org: string | null, address: string | null, phone: string | null, mail: string | null): string {
  if (!name) return "Ingen kund angiven";
  return [name, org && `Org.nr ${org}`, address, phone, mail].filter(Boolean).join("\n");
}

function machineLines(machine: Detail["machine"]): string {
  if (!machine) return "Ingen maskin angiven";
  const details = [machine.registration_number && `Reg.nr ${machine.registration_number}`, machine.year && `Årsmodell ${machine.year}`].filter(Boolean);
  return [`${machine.machine_number} ${machine.model}`, details.join(" · ")].filter(Boolean).join("\n");
}

function twoColumns(leftTitle: string, left: string, rightTitle: string, right: string): PdfBlock {
  const [a, b] = [left.split("\n"), right.split("\n")];
  const rows: string[][] = [];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) rows.push([a[index] ?? "", b[index] ?? ""]);
  return { kind: "table", columns: [{ title: leftTitle, width: 1 }, { title: rightTitle, width: 1 }], rows };
}

export function serviceReport(state: State, orderId: string): FileAnswer {
  const detail = orderDetail(state, orderId);
  const order = detail.work_order;
  const done = order.status === "completed" || order.status === "invoiced";
  const blocks: PdfBlock[] = [
    { kind: "title", text: "Servicerapport" },
    { kind: "text", text: `Arbetsorder ${order.order_number} · ${done && order.completed_at ? `klar ${day(order.completed_at)}` : (STATUS_TEXT[order.status] ?? order.status).toLowerCase()}` },
  ];
  if (!done) blocks.push({ kind: "text", text: "Arbetet är inte klart. Rapporten visar läget just nu.", bold: true });
  blocks.push({ kind: "space", height: 10 });
  const customer = detail.customer;
  blocks.push(twoColumns("KUND", customerLines(customer?.name ?? null, customer?.org_number ?? null, customer?.address ?? null, customer?.phone ?? null, null), "MASKIN", machineLines(detail.machine)));
  if (order.description) blocks.push({ kind: "heading", text: "Uppdrag" }, { kind: "text", text: order.description });
  blocks.push({ kind: "heading", text: "Utfört arbete" }, { kind: "text", text: order.work_text || "Ingen text om arbetet ännu." });
  const sessions = detail.sessions.filter((session) => session.started_at !== null);
  const worked = detail.sessions.reduce((sum, session) => sum + session.seconds, 0);
  const times = [
    sessions.length ? `Påbörjat ${at(sessions.map((session) => session.started_at as string).sort()[0] ?? null)}` : null,
    order.completed_at ? `klart ${at(order.completed_at)}` : null,
  ].filter(Boolean).join(", ");
  let workedText = `Arbetad tid ${Math.floor(worked / 3600)} h ${Math.floor(worked / 60) % 60} min`;
  if (done && order.billed_hours !== null) workedText += `, debiterad tid ${amount(order.billed_hours, "h")}`;
  blocks.push({ kind: "heading", text: "Arbetstid" }, { kind: "text", text: times ? `${times}. ${workedText}.` : `${workedText}.` });
  const technicians = [...new Set(detail.sessions.map((session) => state.users.find((user) => user.id === session.user_id)?.email).filter(Boolean))].sort();
  if (technicians.length) blocks.push({ kind: "text", text: `Tekniker: ${technicians.join(", ")}` });
  blocks.push({ kind: "heading", text: "Material" });
  if (detail.lines.length) {
    blocks.push({
      kind: "table",
      columns: [{ title: "Artikelnr", width: 30 }, { title: "Benämning", width: 70 }, { title: "Batch / serienummer", width: 45 }, { title: "Antal", width: 25, right: true }],
      rows: detail.lines.map((line) => [
        line.article_number, line.name,
        line.lots.map((lot) => lot.number + (lot.best_before ? ` (bäst före ${lot.best_before})` : "")).join(", ") || "–",
        amount(line.quantity, line.unit),
      ]),
    });
  } else {
    blocks.push({ kind: "text", text: "Inget material." });
  }
  if (detail.charges.length) {
    const units: Record<string, string> = { travel_time: "h", callout: "st", mileage: "km" };
    blocks.push({ kind: "heading", text: "Resor" }, {
      kind: "table",
      columns: [{ title: "Typ", width: 35 }, { title: "Notering", width: 110 }, { title: "Antal", width: 25, right: true }],
      rows: detail.charges.map((charge) => [CHARGE_TEXT[charge.kind] ?? charge.kind, charge.note ?? "–", amount(charge.quantity, units[charge.kind])]),
    });
  }
  if (detail.photos.length) {
    blocks.push({ kind: "heading", text: "Foton" });
    for (const photo of detail.photos) {
      blocks.push({ kind: "text", text: (PHOTO_TEXT[photo.kind] ?? photo.kind) + (photo.caption ? `: ${photo.caption}` : ""), small: true });
    }
    blocks.push({ kind: "text", text: "Bilderna visas i appen; demoversionen lägger inte in dem i PDF:en.", small: true });
  }
  blocks.push({ kind: "signature" });
  return {
    bytes: pdf([...blocks, ...sellerFooter(state)], { company: sellerName(state, TENANT_NAME), title: "Servicerapport", reference: `Arbetsorder ${order.order_number}`, logo: pdfLogo(state) }),
    mediaType: "application/pdf",
    name: `servicerapport-${order.order_number}.pdf`,
  };
}

const PRIORITY_TEXT: Record<string, string> = { low: "Låg", normal: "Normal", high: "Hög", urgent: "Akut" };

/** The job sheet for the technician (documents.job_sheet): where, who to
 * call, the machine, the task, the material planned and the machine's
 * last jobs. No prices. */
export function jobSheet(state: State, orderId: string): FileAnswer {
  const detail = orderDetail(state, orderId);
  const order = detail.work_order;
  const technician = order.assigned_to ? state.users.find((user) => user.id === order.assigned_to)?.email ?? "Ej tilldelad" : "Ej tilldelad";
  const customer = detail.customer;
  const machine = detail.machine;
  const blocks: PdfBlock[] = [
    { kind: "title", text: "Arbetsorder" },
    {
      kind: "table",
      columns: [{ title: "ORDER", width: 1 }, { title: "PLANERAD", width: 1 }, { title: "PRIORITET", width: 1 }, { title: "TEKNIKER", width: 1.4 }],
      rows: [[order.order_number, order.planned_date ?? "Ingen dag satt", PRIORITY_TEXT[order.priority] ?? order.priority, technician]],
    },
    { kind: "space", height: 6 },
    twoColumns(
      "KUND OCH PLATS",
      customerLines(customer?.name ?? null, null, customer?.address ?? null, customer?.phone ?? null, customer?.email ?? null),
      "MASKIN",
      machineLines(machine) + (machine?.notes ? `\n${machine.notes}` : ""),
    ),
  ];
  if (order.customer_reference) blocks.push({ kind: "text", text: `Er referens: ${order.customer_reference}` });
  blocks.push({ kind: "heading", text: "Uppdrag" }, { kind: "text", text: order.description || "Ingen beskrivning." });
  const planned = plannedParts(state, order.id);
  blocks.push({ kind: "heading", text: "Planerat material" });
  if (planned.length) {
    blocks.push({
      kind: "table",
      columns: [{ title: "Artikelnr", width: 35 }, { title: "Benämning", width: 85 }, { title: "Antal", width: 25, right: true }],
      rows: planned.map((line) => [line.article_number, line.name, amount(line.quantity, line.unit)]),
    });
  } else {
    blocks.push({ kind: "text", text: "Inget planerat material." });
  }
  const history = detail.machine_history.slice(0, 3);
  if (history.length) {
    blocks.push({ kind: "heading", text: "Senast på maskinen" }, {
      kind: "table",
      columns: [{ title: "Klart", width: 25 }, { title: "Order", width: 20 }, { title: "Utfört", width: 100 }],
      rows: history.map((entry) => [entry.completed_at ? day(entry.completed_at) : "–", entry.order_number, entry.text || "–"]),
    });
  }
  blocks.push({ kind: "space", height: 10 }, { kind: "text", text: "Öppna jobbet i appen för att starta klockan, ta ut material och skriva vad som gjordes.", small: true });
  return {
    bytes: pdf([...blocks, ...sellerFooter(state)], { company: sellerName(state, TENANT_NAME), title: "Arbetsorder", reference: `Arbetsorder ${order.order_number}`, logo: pdfLogo(state) }),
    mediaType: "application/pdf",
    name: `arbetsorder-${order.order_number}.pdf`,
  };
}

// The seller's details last on the page, as the real PDFs' footer.
function sellerFooter(state: State): PdfBlock[] {
  return [{ kind: "space", height: 14 }, ...sellerLines(state, TENANT_NAME).map((text): PdfBlock => ({ kind: "text", text, small: true }))];
}

export function invoiceBasisPdf(state: State, orderId: string): FileAnswer {
  const detail = orderDetail(state, orderId);
  const order = detail.work_order;
  const basis = detail.basis;
  const blocks: PdfBlock[] = [{ kind: "title", text: "Fakturaunderlag" }];
  if (basis.frozen) {
    blocks.push({ kind: "text", text: `Arbetsorder ${order.order_number} · fakturerad ${day(basis.created_at)}` });
  } else {
    blocks.push(
      { kind: "text", text: `Arbetsorder ${order.order_number} · ${day(nowIso())}` },
      { kind: "text", text: "Preliminärt: ordern är inte fakturerad, och priserna kan ändras.", bold: true },
    );
  }
  blocks.push({ kind: "space", height: 10 });
  const billed = basis.billed_to;
  const customer = detail.customer;
  let party = billed
    ? customerLines(billed.customer_name ?? null, billed.customer_org_number ?? null, billed.customer_address ?? null, null, billed.customer_email ?? null)
    : customerLines(customer?.name ?? null, customer?.org_number ?? null, customer?.address ?? null, null, customer?.email ?? null);
  const machine = billed ? billed.machine ?? "Ingen maskin angiven" : machineLines(detail.machine);
  if (order.customer_reference) party += `\nEr referens: ${order.customer_reference}`;
  blocks.push(twoColumns("FAKTURERAS TILL", party, "MASKIN", machine));
  const terms = (billed ? billed.customer_terms : customer?.terms) || paymentTerms(state);
  blocks.push({ kind: "space", height: 6 }, { kind: "text", text: `Betalningsvillkor: ${terms}` });
  blocks.push({ kind: "heading", text: "Utfört arbete" }, { kind: "text", text: (billed ? billed.work_text : order.work_text) || "–" });
  blocks.push({ kind: "heading", text: "Rader" }, {
    kind: "table",
    columns: [{ title: "Benämning", width: 75 }, { title: "Antal", width: 22, right: true }, { title: "À-pris", width: 26, right: true }, { title: "Rabatt", width: 18, right: true }, { title: "Belopp", width: 28, right: true }],
    // As the real PDF: travel and material under their own category with
    // the subtotal; the work is one row and needs no heading.
    rows: (["labor", "travel", "material"] as const).flatMap((category) => {
      const rows = basis.lines.filter((line) => (line.kind === "labor" ? "labor" : line.kind === "part" ? "material" : "travel") === category);
      if (rows.length === 0) return [];
      const subtotal = rows.reduce((sum, line) => (line.amount === null ? sum : sum + Math.round(Number(line.amount) * 100)), 0) / 100;
      const head = category === "labor" ? [] : [[category === "travel" ? "RESOR" : "MATERIAL", "", "", "", kr(subtotal)]];
      return [
        ...head,
        ...rows.map((line) => [
          line.description + (line.article_number ? ` (${line.article_number})` : ""), amount(line.quantity, line.unit), kr(line.unit_price),
          Number(line.discount_percent) ? `${amount(line.discount_percent)} %` : "–", kr(line.amount),
        ]),
      ];
    }),
  });
  if (basis.unpriced) blocks.push({ kind: "text", text: `${basis.unpriced} rad(er) saknar pris och ingår inte i summan.`, bold: true });
  blocks.push({ kind: "heading", text: "Momsspecifikation" }, {
    kind: "table",
    columns: [{ title: "", width: 90 }, { title: "", width: 40, right: true }],
    rows: [
      ["Summa exklusive moms", kr(basis.net_amount)],
      [`Moms ${amount(basis.vat_percent)} %`, kr(basis.vat_amount)],
      ["Att betala", kr(basis.total_amount)],
    ],
    boldLast: true,
  });
  return {
    bytes: pdf([...blocks, ...sellerFooter(state)], { company: sellerName(state, TENANT_NAME), title: "Fakturaunderlag", reference: `Arbetsorder ${order.order_number}`, logo: pdfLogo(state) }),
    mediaType: "application/pdf",
    name: `fakturaunderlag-${order.order_number}.pdf`,
  };
}

// -------------------------
// Stock movements for a period, and slow movers (reports.py)
// -------------------------

const MOVEMENT_TEXT: Record<string, string> = {
  opening_balance: "Ingående saldo", receipt: "Inleverans", withdrawal: "Uttag", return: "Retur",
  transfer_in: "Flytt in", transfer_out: "Flytt ut", count_adjustment: "Avstämning",
  tracking_change: "Spårning ändrad", stock_count: "Inventering",
};
const MAX_PERIOD_DAYS = 366;

function dayParam(query: URLSearchParams, name: string): string {
  const value = query.get(name);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Fail(422, [{ loc: ["query", name], msg: "Field required", type: "missing" }]);
  }
  return value;
}

export function movementsFile(state: State, query: URLSearchParams, format: string): FileAnswer {
  const from = dayParam(query, "from");
  const to = dayParam(query, "to");
  if (to < from) throw new Fail(422, "The period ends before it starts");
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_PERIOD_DAYS) {
    throw new Fail(422, `The period can be at most ${MAX_PERIOD_DAYS} days`);
  }
  const rows = state.movements
    .filter((movement) => {
      const day = localDate(movement.created_at) as string;
      return day >= from && day <= to;
    })
    .sort((a, b) => a.sequence - b.sequence)
    .map((movement) => {
      const part = state.parts.find((item) => item.id === movement.part_id);
      const withdrawal = state.withdrawals.find((item) => item.id === movement.withdrawal_id);
      const order = withdrawal ? state.workOrders.find((item) => item.id === withdrawal.work_order_id) : undefined;
      const price = part?.purchase_price ?? null;
      return [
        movement.created_at, MOVEMENT_TEXT[movement.kind] ?? movement.kind, part?.article_number ?? "", part?.name ?? "",
        part?.unit ?? "", state.locations.find((item) => item.id === movement.location_id)?.code ?? "",
        movement.lot_id ? state.lots.find((item) => item.id === movement.lot_id)?.number ?? null : null,
        movement.quantity, movement.balance_after, price, price === null ? null : money(movement.quantity * price),
        order?.order_number ?? null,
        movement.receipt_id ? state.receipts.find((item) => item.id === movement.receipt_id)?.reference ?? null : null,
        state.users.find((item) => item.id === movement.user_id)?.email ?? null,
      ];
    });
  const movementTable = table("Lagerhändelser", [
    { title: "Tid", kind: "datetime", width: 17 }, { title: "Händelse", width: 16 }, { title: "Artikelnummer", width: 16 },
    { title: "Benämning", width: 32 }, { title: "Enhet", width: 7 }, { title: "Plats", width: 12 },
    { title: "Batch/serienummer", width: 18 }, { title: "Antal", kind: "quantity", width: 10 },
    { title: "Saldo efter på platsen", kind: "quantity", width: 12 }, { title: "Inköpspris nu", kind: "money", width: 12 },
    { title: "Värde (inköp)", kind: "money", width: 14, total: true }, { title: "Arbetsorder", width: 12 },
    { title: "Referens", width: 18 }, { title: "Användare", width: 26 },
  ], rows);
  const name = `lagerhandelser-${from}-${to}`;
  if (format === "csv") return { bytes: tableCsv(movementTable), mediaType: CSV, name: `${name}.csv` };
  const info: [string, unknown, Kind?][] = [["Företag", TENANT_NAME], ["Från och med", from], ["Till och med", to], ["Rader", rows.length]];
  return { bytes: tablesXlsx([movementTable], info), mediaType: XLSX, name: `${name}.xlsx` };
}

export function slowMoversFile(state: State, query: URLSearchParams, format: string): FileAnswer {
  const months = Number(query.get("months") ?? 12);
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    throw new Fail(422, [{ loc: ["query", "months"], msg: "Input should be between 1 and 60", type: "less_than_equal" }]);
  }
  const since = new Date(Date.now() - Math.round(months * 30.44) * 86_400_000).toISOString();
  const rows: unknown[][] = [];
  for (const part of state.parts) {
    const stock = qty(state.balances.filter((item) => item.part_id === part.id).reduce((sum, item) => sum + item.quantity, 0));
    if (stock <= 0) continue;
    const own = state.movements.filter((item) => item.part_id === part.id);
    const latest = (kind: string) => own.filter((item) => item.kind === kind).map((item) => item.created_at).sort().at(-1) ?? null;
    const taken = latest("withdrawal");
    if (taken !== null && taken >= since) continue;
    const received = latest("receipt");
    rows.push([
      part.article_number, part.name, part.unit, stock, taken ? localDate(taken) : null, received ? localDate(received) : null,
      part.purchase_price, part.purchase_price === null ? null : money(stock * part.purchase_price),
    ]);
  }
  rows.sort((a, b) => (Number(b[7]) || 0) - (Number(a[7]) || 0) || String(a[0]).toUpperCase().localeCompare(String(b[0]).toUpperCase()));
  const slowTable = table("Utan uttag", [
    { title: "Artikelnummer", width: 16 }, { title: "Benämning", width: 32 }, { title: "Enhet", width: 7 },
    { title: "Saldo", kind: "quantity", width: 10 }, { title: "Senaste uttag", kind: "date", width: 14 },
    { title: "Senaste inleverans", kind: "date", width: 14 }, { title: "Inköpspris", kind: "money", width: 12 },
    { title: "Lagervärde inköp", kind: "money", width: 16, total: true },
  ], rows);
  const name = `utan-uttag-${months}-man-${localDate(nowIso())}`;
  if (format === "csv") return { bytes: tableCsv(slowTable), mediaType: CSV, name: `${name}.csv` };
  const info: [string, unknown, Kind?][] = [["Företag", TENANT_NAME], ["Inget uttag på", `${months} månader`], ["Artiklar", rows.length]];
  return { bytes: tablesXlsx([slowTable], info), mediaType: XLSX, name: `${name}.xlsx` };
}
