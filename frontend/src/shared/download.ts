// Files from the API: PDFs, CSV and Excel reports, Pyramid files, images. Fetched with
// the session (none of them is public) and saved from a local URL.

// The reports come as CSV (semicolons and decimal commas, for Excel in
// Swedish) or as an Excel workbook.
export type ReportFormat = "csv" | "xlsx";

export const REPORT_FORMATS: { format: ReportFormat; label: string }[] = [
  { format: "csv", label: "CSV" },
  { format: "xlsx", label: "Excel" },
];

const FILE_TYPES = [
  "image/",
  "application/pdf",
  "text/csv",
  // Pyramid files in XML (src/office/ErpPanel.tsx).
  "application/xml",
  "text/xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

// Whether a response with this Content-Type is a file rather than JSON.
export function isFileType(contentType: string | null): boolean {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return type !== "" && FILE_TYPES.some((prefix) => type.startsWith(prefix));
}

// Never a path: a name with folders in it is cut to its last part.
function baseName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? "";
  return last.trim();
}

// The file name in a Content-Disposition header: the UTF-8 name
// (filename*=UTF-8''...) if there is one, else the plain filename="...".
// Empty when the header names none.
export function fileNameFrom(contentDisposition: string | null): string {
  if (!contentDisposition) return "";
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition);
  if (encoded) {
    try {
      const name = baseName(decodeURIComponent((encoded[1] ?? "").trim()));
      if (name) return name;
    } catch {
      // A broken encoding: fall back to the plain name.
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(contentDisposition);
  if (!plain) return "";
  return baseName((plain[1] ?? plain[2] ?? "").replace(/\\(.)/g, "$1"));
}

// Saves a fetched file in the browser's downloads. The local URL is
// released a minute later, once the browser has started the download.
export function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
