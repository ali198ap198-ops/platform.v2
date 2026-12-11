// Labels on A4 sheets (3 x 8 of 70 x 37 mm) with a Code 128 barcode, as
// backend/app/workshop/labels.py prints them: parts (article number, name,
// the part's own barcode else the article number) and locations (the code
// large, which the counting view reads as "count this shelf").

import { Fail, type State, notFound } from "./core.ts";
import { type FileAnswer, encode, pdfString, textWidth } from "./files.ts";

const MM = 72 / 25.4;
const COLUMNS = 3;
const ROWS = 8;
const LABEL_WIDTH = 70 * MM;
const LABEL_HEIGHT = 37 * MM;
const PAD = 4 * MM;
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MAX_LABELS = 500;

// Bar and space widths of the Code 128 symbols 0..105 and the stop.
const PATTERNS = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(" ");
const START_B = 104;

type Label = { title: string; size: number; text: string; code: string };

/** Code 128 set B (printable ASCII); other characters become "?". */
function bars(value: string): number[] {
  const codes = [...value].map((char) => {
    const code = char.charCodeAt(0);
    return code >= 32 && code < 127 ? code - 32 : 31;
  });
  const check = (START_B + codes.reduce((sum, code, index) => sum + code * (index + 1), 0)) % 103;
  return [START_B, ...codes, check, 106].flatMap((symbol) => [...(PATTERNS[symbol] ?? "")].map(Number));
}

function fit(value: string, size: number, bold: boolean, width: number): string {
  if (textWidth(value, size, bold) <= width) return value;
  let cut = value;
  while (cut && textWidth(`${cut}…`, size, bold) > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function render(labels: Label[], copies: number): Uint8Array {
  const items = labels.flatMap((label) => Array.from({ length: copies }, () => label)).slice(0, MAX_LABELS);
  const pages: string[][] = [];
  const left = (PAGE_WIDTH - COLUMNS * LABEL_WIDTH) / 2;
  const top = PAGE_HEIGHT - (PAGE_HEIGHT - ROWS * LABEL_HEIGHT) / 2;
  const inner = LABEL_WIDTH - 2 * PAD;
  const write = (page: string[], x: number, y: number, value: string, size: number, bold: boolean) =>
    page.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(value)} Tj ET`);
  items.forEach((label, index) => {
    const slot = index % (COLUMNS * ROWS);
    if (slot === 0) pages.push([]);
    const page = pages[pages.length - 1] as string[];
    const x = left + (slot % COLUMNS) * LABEL_WIDTH + PAD;
    const y = top - (Math.floor(slot / COLUMNS) + 1) * LABEL_HEIGHT + PAD;
    write(page, x, y + LABEL_HEIGHT - 2 * PAD - label.size + 2, fit(label.title, label.size, true, inner), label.size, true);
    write(page, x, y + LABEL_HEIGHT - 2 * PAD - label.size - 9, fit(label.text, 8, false, inner), 8, false);
    const widths = bars(label.code);
    const modules = widths.reduce((sum, width) => sum + width, 0);
    const module = Math.min(0.33 * MM, inner / modules);
    let barX = x + Math.max(0, (inner - modules * module) / 2);
    const rects: string[] = [];
    widths.forEach((width, bar) => {
      if (bar % 2 === 0) rects.push(`${barX.toFixed(2)} ${(y + 4 * MM).toFixed(2)} ${(width * module).toFixed(2)} ${(11 * MM).toFixed(2)} re`);
      barX += width * module;
    });
    page.push(`${rects.join(" ")} f`);
    const code = fit(label.code, 7, false, inner);
    write(page, x + (inner - textWidth(code, 7, false)) / 2, y, code, 7, false);
  });
  if (!pages.length) {
    pages.push([]);
    write(pages[0] as string[], 20 * MM, PAGE_HEIGHT - 20 * MM, "Inga etiketter valda.", 10, false);
  }
  const objects: string[] = [];
  const add = (content: string) => objects.push(content);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const pagesId = add("");
  const kids: number[] = [];
  for (const content of pages) {
    const stream = content.join("\n");
    const streamId = add(`<< /Length ${encode(stream, "windows-1252").length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 1 0 R /F2 2 0 R >> >> /Contents ${streamId} 0 R >>`));
  }
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const info = add("<< /Title (Etiketter) >>");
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

function ids(query: URLSearchParams, name: string): string[] {
  const values = query.getAll(name);
  if (!values.length) throw new Fail(422, [{ loc: ["query", name], msg: "Field required", type: "missing" }]);
  if (values.length > MAX_LABELS) throw new Fail(422, [{ loc: ["query", name], msg: `List should have at most ${MAX_LABELS} items`, type: "too_long" }]);
  return [...new Set(values)];
}

function copies(query: URLSearchParams): number {
  const value = Number(query.get("copies") ?? 1);
  if (!Number.isInteger(value) || value < 1 || value > 50) {
    throw new Fail(422, [{ loc: ["query", "copies"], msg: "Input should be between 1 and 50", type: "less_than_equal" }]);
  }
  return value;
}

export function partLabels(state: State, query: URLSearchParams): FileAnswer {
  const labels = ids(query, "part_id").map((id) => {
    const part = state.parts.find((item) => item.id === id);
    if (!part) throw notFound("Part");
    const code = state.barcodes.filter((item) => item.part_id === part.id && item.factor === 1)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]?.code ?? part.article_number;
    return { title: part.article_number, size: 16, text: part.name, code };
  });
  return { bytes: render(labels, copies(query)), mediaType: "application/pdf", name: "etiketter-artiklar.pdf" };
}

export function locationLabels(state: State, query: URLSearchParams): FileAnswer {
  const labels = ids(query, "location_id").map((id) => {
    const location = state.locations.find((item) => item.id === id);
    if (!location) throw notFound("Location");
    return { title: location.code, size: 22, text: location.name, code: location.code };
  });
  return { bytes: render(labels, copies(query)), mediaType: "application/pdf", name: "etiketter-platser.pdf" };
}
