// Files the demo makes: CSV and Excel tables (as backend/app/workshop/
// tables.py), simple PDF documents, and text in the encodings the ERP's
// files use.

import { TIME_ZONE } from "./core.ts";

export type FileAnswer = { bytes: Uint8Array; mediaType: string; name: string };

// -------------------------
// Text encodings
// -------------------------

// Windows-1252 bytes 0x80-0x9F; the rest of 0x00-0xFF is Latin-1.
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88,
  0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93,
  0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** `value` in `encoding`; a character the encoding lacks becomes "?". */
export function encode(value: string, encoding: string): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(value);
  const bytes: number[] = [];
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) bytes.push(code);
    else if (encoding === "windows-1252" && CP1252[code] !== undefined) bytes.push(CP1252[code] as number);
    else if (encoding === "iso-8859-1" && code <= 0xff) bytes.push(code);
    else bytes.push(0x3f);
  }
  return Uint8Array.from(bytes);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// -------------------------
// CSV
// -------------------------

/** Python's csv.writer with QUOTE_MINIMAL. */
export function csvLine(cells: string[], delimiter: string): string {
  return cells
    .map((cell) => (cell.includes(delimiter) || cell.includes('"') || cell.includes("\r") || cell.includes("\n") ? `"${cell.replaceAll('"', '""')}"` : cell))
    .join(delimiter);
}

/** Rows of a CSV text; null where the quoting is broken. */
export function parseCsv(value: string, delimiter: string): { cells: string[]; line: number }[] | null {
  const rows: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] as string;
    if (quoted) {
      if (char === '"') {
        if (value[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        if (char === "\n") line += 1;
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && value[index + 1] === "\n") index += 1;
      cells.push(cell);
      rows.push({ cells, line: start });
      cells = [];
      cell = "";
      line += 1;
      start = line;
    } else {
      cell += char;
    }
  }
  if (quoted) return null;
  if (cell !== "" || cells.length) {
    cells.push(cell);
    rows.push({ cells, line: start });
  }
  return rows;
}

// -------------------------
// Tables: CSV and Excel
// -------------------------

export type Kind = "text" | "quantity" | "money" | "yes_no" | "date" | "datetime";
export type Column = { title: string; kind?: Kind; width?: number; total?: boolean };
export type Table = { name: string; columns: Column[]; rows: unknown[][] };

export function localTime(iso: string): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso));
}

function numberText(value: unknown, kind: Kind): string {
  const numeric = Number(value);
  const shown = kind === "money" ? numeric.toFixed(2) : String(Math.round(numeric * 1000) / 1000);
  return shown.replace(".", ",");
}

function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvValue(value: unknown, kind: Kind): string {
  if (value === null || value === undefined) return "";
  if (kind === "yes_no") return value ? "Ja" : "Nej";
  if (kind === "quantity" || kind === "money") return numberText(value, kind);
  if (kind === "datetime") return localTime(String(value));
  return safeText(String(value));
}

export function tableCsv(table: Table): Uint8Array {
  const lines = [csvLine(table.columns.map((column) => column.title), ";")];
  for (const row of table.rows) {
    lines.push(csvLine(row.map((value, index) => csvValue(value, table.columns[index]?.kind ?? "text")), ";"));
  }
  return encode(`﻿${lines.join("\r\n")}\r\n`, "utf-8");
}

const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function columnLetter(index: number): string {
  let value = "";
  let number = index;
  while (number > 0) {
    const rest = (number - 1) % 26;
    value = String.fromCharCode(65 + rest) + value;
    number = Math.floor((number - 1) / 26);
  }
  return value;
}

function cellXml(ref: string, value: unknown, kind: Kind, bold = false): string {
  const style = bold ? ' s="1"' : "";
  if (value === null || value === undefined || value === "") return "";
  if ((kind === "quantity" || kind === "money") && Number.isFinite(Number(value))) {
    return `<c r="${ref}"${kind === "money" ? ' s="2"' : style}><v>${Number(value)}</v></c>`;
  }
  const shown = kind === "yes_no" ? (value ? "Ja" : "Nej") : kind === "datetime" ? localTime(String(value)) : String(value);
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(shown)}</t></is></c>`;
}

function sheetXml(rows: string[], widths: number[], filter: string | null): string {
  const cols = widths.length ? `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${filter ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView></sheetViews>${cols}<sheetData>${rows.join("")}</sheetData>${filter ? `<autoFilter ref="${filter}"/>` : ""}</worksheet>`;
}

/** The tables as sheets after an "Info" sheet, like openpyxl writes them. */
export function tablesXlsx(tables: Table[], info: [string, unknown, Kind?][]): Uint8Array {
  const sheets: { name: string; xml: string }[] = [];
  if (info.length) {
    const rows = info.map(([label, value, kind], index) => `<row r="${index + 1}">${cellXml(`A${index + 1}`, label, "text", true)}${cellXml(`B${index + 1}`, value, kind ?? (typeof value === "number" ? "quantity" : "text"))}</row>`);
    sheets.push({ name: "Info", xml: sheetXml(rows, [40, 60], null) });
  }
  for (const table of tables) {
    const rows = [`<row r="1">${table.columns.map((column, index) => cellXml(`${columnLetter(index + 1)}1`, column.title, "text", true)).join("")}</row>`];
    table.rows.forEach((row, rowIndex) => {
      const number = rowIndex + 2;
      rows.push(`<row r="${number}">${row.map((value, index) => cellXml(`${columnLetter(index + 1)}${number}`, value, table.columns[index]?.kind ?? "text")).join("")}</row>`);
    });
    const last = table.rows.length + 1;
    if (table.columns.some((column) => column.total)) {
      const total = last + 2;
      const cells = [cellXml(`A${total}`, "Summa", "text", true)];
      table.columns.forEach((column, index) => {
        if (!column.total) return;
        const letter = columnLetter(index + 1);
        cells.push(`<c r="${letter}${total}" s="2"><f>SUBTOTAL(109,${letter}2:${letter}${last})</f></c>`);
      });
      rows.push(`<row r="${total}">${cells.join("")}</row>`);
    }
    sheets.push({
      name: table.name.slice(0, 31),
      xml: sheetXml(rows, table.columns.map((column) => column.width ?? 14), `A1:${columnLetter(table.columns.length)}${last}`),
    });
  }
  const files: [string, string][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${xml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map((sheet, index): [string, string] => [`xl/worksheets/sheet${index + 1}.xml`, sheet.xml]),
  ];
  return zip(files.map(([name, content]) => [name, encode(content, "utf-8")]));
}

// -------------------------
// ZIP (stored, for .xlsx)
// -------------------------

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries: [string, Uint8Array][]): Uint8Array {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = encode(name, "utf-8");
    const crc = crc32(data);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(8, 0, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, nameBytes.length, true);
    local.push(new Uint8Array(header.buffer), nameBytes, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralBytes = concat(central);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralBytes.length, true);
  end.setUint32(16, offset, true);
  return concat([...local, centralBytes, new Uint8Array(end.buffer)]);
}

// -------------------------
// PDF
// -------------------------

export type PdfBlock =
  | { kind: "title"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string; bold?: boolean; small?: boolean }
  | { kind: "table"; columns: { title: string; width: number; right?: boolean }[]; rows: string[][]; boldLast?: boolean }
  | { kind: "space"; height: number }
  | { kind: "signature" };

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 48;

// Helvetica's widths (per 1000) for the characters a Swedish text uses;
// others count as 556.
const WIDTHS: Record<string, number> = {
  " ": 278, "!": 278, '"': 355, "%": 889, "&": 667, "'": 191, "(": 333, ")": 333, "*": 389, "+": 584, ",": 278, "-": 333,
  ".": 278, "/": 278, ":": 278, ";": 278, "=": 584, "?": 556, "@": 1015, I: 278, J: 500, M: 833, W: 944, f: 278, i: 222,
  j: 222, l: 222, m: 833, r: 333, t: 278, w: 722, "–": 556, "·": 278, "›": 333, À: 667, Å: 667, Ä: 667, Ö: 778,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, K: 667, L: 556, N: 722, O: 778, P: 667, Q: 778,
  R: 722, S: 667, T: 611, U: 722, V: 667, X: 667, Y: 667, Z: 611, c: 500, k: 500, s: 500, v: 500, x: 500, y: 500, z: 500,
};

export function textWidth(value: string, size: number, bold: boolean): number {
  let width = 0;
  for (const char of value) width += WIDTHS[char] ?? 556;
  return (width * size * (bold ? 1.05 : 1)) / 1000;
}

function wrap(value: string, width: number, size: number, bold: boolean): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size, bold) > width) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function pdfString(value: string): string {
  const bytes = encode(value, "windows-1252");
  let out = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    out += char === "(" || char === ")" || char === "\\" ? `\\${char}` : byte > 126 ? `\\${byte.toString(8).padStart(3, "0")}` : char;
  }
  return `(${out})`;
}

/** A simple A4 document with Helvetica, header and page numbers. */
export type PdfLogo = { hex: string; width: number; height: number };

// The logo stands on a line under the top, at most this high and wide
// (documents.py LOGO_HEIGHT, LOGO_MAX_WIDTH), the name beside it.
const LOGO_HEIGHT = 42.5;
const LOGO_MAX_WIDTH = 156;
const LOGO_LINE = PAGE_HEIGHT - 62;

/** A simple A4 document with Helvetica, header and page numbers, and the
 * company's logo in the header when it has one. */
export function pdf(blocks: PdfBlock[], header: { company: string; title: string; reference: string; logo?: PdfLogo | null }): Uint8Array {
  const pages: string[][] = [[]];
  const top = header.logo ? LOGO_LINE - 22 : PAGE_HEIGHT - MARGIN - 20;
  let y = top;
  const page = () => pages[pages.length - 1] as string[];
  const need = (height: number) => {
    if (y - height < MARGIN + 20) {
      pages.push([]);
      y = top;
    }
  };
  const write = (x: number, value: string, size: number, bold = false, right = false) => {
    const at = right ? x - textWidth(value, size, bold) : x;
    page().push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${at.toFixed(1)} ${y.toFixed(1)} Td ${pdfString(value)} Tj ET`);
  };
  const rule = (weight: number) => page().push(`${weight} w ${MARGIN} ${(y + 4).toFixed(1)} m ${PAGE_WIDTH - MARGIN} ${(y + 4).toFixed(1)} l S`);
  const usable = PAGE_WIDTH - 2 * MARGIN;
  for (const block of blocks) {
    if (block.kind === "space") {
      y -= block.height;
    } else if (block.kind === "title") {
      need(30);
      y -= 6;
      write(MARGIN, block.text, 20, true);
      y -= 24;
    } else if (block.kind === "heading") {
      need(34);
      y -= 10;
      write(MARGIN, block.text, 12, true);
      y -= 18;
    } else if (block.kind === "text") {
      const size = block.small ? 8.5 : 10;
      for (const line of wrap(block.text, usable, size, block.bold ?? false)) {
        need(14);
        write(MARGIN, line, size, block.bold);
        y -= size + 4;
      }
    } else if (block.kind === "signature") {
      need(60);
      y -= 40;
      page().push(`0.6 w ${MARGIN} ${y.toFixed(1)} m ${MARGIN + 200} ${y.toFixed(1)} l S ${MARGIN + 250} ${y.toFixed(1)} m ${MARGIN + 450} ${y.toFixed(1)} l S`);
      y -= 12;
      write(MARGIN, "Kundens underskrift", 8.5);
      write(MARGIN + 250, "Namnförtydligande", 8.5);
      y -= 12;
    } else {
      const scale = usable / block.columns.reduce((sum, column) => sum + column.width, 0);
      const xs: number[] = [];
      let x = MARGIN;
      for (const column of block.columns) {
        xs.push(x);
        x += column.width * scale;
      }
      need(30);
      block.columns.forEach((column, index) => {
        write(column.right ? (xs[index] as number) + column.width * scale - 4 : (xs[index] as number), column.title, 9, true, column.right);
      });
      y -= 6;
      rule(0.8);
      y -= 10;
      block.rows.forEach((row, rowIndex) => {
        const bold = block.boldLast === true && rowIndex === block.rows.length - 1;
        const cells = row.map((cell, index) => wrap(cell, (block.columns[index]?.width ?? 10) * scale - 6, 9, bold));
        const height = Math.max(...cells.map((lines) => lines.length)) * 12;
        need(height + 6);
        const top = y;
        cells.forEach((lines, index) => {
          const column = block.columns[index];
          lines.forEach((line, lineIndex) => {
            y = top - lineIndex * 12;
            write(column?.right ? (xs[index] as number) + (column.width * scale) - 4 : (xs[index] as number), line, 9, bold, column?.right);
          });
        });
        y = top - height + 6;
        rule(0.3);
        y -= 10;
      });
      y -= 4;
    }
  }
  const objects: string[] = [];
  const add = (content: string) => {
    objects.push(content);
    return objects.length;
  };
  const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const logo = header.logo;
  const logoId = logo
    ? add(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${logo.hex.length + 1} >>\nstream\n${logo.hex}>\nendstream`)
    : null;
  const pagesId = objects.length + 1;
  add("");
  const kids: number[] = [];
  const reference = `${header.title} · ${header.reference}`;
  const right = (value: string, size: number, bold = false) => (PAGE_WIDTH - MARGIN - textWidth(value, size, bold)).toFixed(1);
  pages.forEach((content, index) => {
    let head: string[];
    if (logo) {
      const scale = Math.min(LOGO_HEIGHT / logo.height, LOGO_MAX_WIDTH / logo.width);
      const [width, height] = [logo.width * scale, logo.height * scale];
      head = [
        `q ${width.toFixed(2)} 0 0 ${height.toFixed(2)} ${MARGIN} ${(LOGO_LINE + 4).toFixed(1)} cm /Logo Do Q`,
        `0.5 w 0.8 0.84 0.88 RG ${MARGIN} ${LOGO_LINE} m ${PAGE_WIDTH - MARGIN} ${LOGO_LINE} l S 0 0 0 RG`,
        `BT /F2 9 Tf ${right(header.company, 9, true)} ${LOGO_LINE + 18.5} Td ${pdfString(header.company)} Tj ET`,
        `BT /F1 9 Tf ${right(reference, 9)} ${LOGO_LINE + 6} Td ${pdfString(reference)} Tj ET`,
      ];
    } else {
      head = [
        `BT /F1 8 Tf ${MARGIN} ${PAGE_HEIGHT - 30} Td ${pdfString(header.company)} Tj ET`,
        `BT /F1 8 Tf ${right(reference, 8)} ${PAGE_HEIGHT - 30} Td ${pdfString(reference)} Tj ET`,
      ];
    }
    head.push(
      `BT /F1 8 Tf ${right(`Sida ${index + 1} av ${pages.length}`, 8)} 26 Td ${pdfString(`Sida ${index + 1} av ${pages.length}`)} Tj ET`,
    );
    const stream = [...head, ...content].join("\n");
    const streamId = add(`<< /Length ${encode(stream, "windows-1252").length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >>${logoId ? ` /XObject << /Logo ${logoId} 0 R >>` : ""} >> /Contents ${streamId} 0 R >>`));
  });
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const info = add(`<< /Title ${pdfString(`${header.title} ${header.reference}`)} /Creator (Fältkoll demo) >>`.replace("(Fältkoll demo)", pdfString("Fältkoll demo")));
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((content, index) => {
    offsets.push(encode(body, "windows-1252").length);
    body += `${index + 1} 0 obj\n${content}\nendobj\n`;
  });
  const xref = encode(body, "windows-1252").length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encode(body, "windows-1252");
}
