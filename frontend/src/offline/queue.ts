// Which changes can wait on the phone until there is a connection, and how
// they are kept: the sync queue's entries.
//
// A change is queued when the phone has no connection, or when the
// connection was lost while it was being sent (then the server may or may
// not have it; the same Idempotency-Key makes sending it again safe). The
// entry's id is that key. Only changes that do not depend on an answer
// the phone cannot know are queued: the clock, material on a job and
// material returned, the work text, travel, photos and counted stock.
// Everything else needs a connection, as before.

export type QueuedField = { name: string; value: string } | { name: string; file: Blob; fileName: string };

export type QueuedBody =
  | { kind: "none" }
  | { kind: "json"; json: unknown }
  | { kind: "form"; fields: QueuedField[] };

export type QueueKind =
  | "start"
  | "pause"
  | "complete"
  | "text"
  | "withdrawal"
  | "return"
  | "charge"
  | "photo"
  | "count";

export type QueueEntry = {
  // The Idempotency-Key the change is sent with, every time.
  id: string;
  userId: string;
  kind: QueueKind;
  method: string;
  path: string;
  body: QueuedBody;
  // When the change was made on the phone (milliseconds).
  createdAt: number;
  // The work order or stock count the change belongs to.
  target: string;
  // "pending": waits to be sent. "failed": the server refused it; it
  // stays, with the reason, until the user removes it.
  state: "pending" | "failed";
  error?: string;
  attempts: number;
};

const ID = "([0-9a-f-]{36})";
const RULES: { kind: QueueKind; method: string; pattern: RegExp; target: "path" | "work_order_id" }[] = [
  { kind: "start", method: "POST", pattern: new RegExp(`^/workshop/work-orders/${ID}/start$`), target: "path" },
  { kind: "pause", method: "POST", pattern: new RegExp(`^/workshop/work-orders/${ID}/pause$`), target: "path" },
  { kind: "complete", method: "POST", pattern: new RegExp(`^/workshop/work-orders/${ID}/complete$`), target: "path" },
  { kind: "text", method: "PATCH", pattern: new RegExp(`^/workshop/work-orders/${ID}$`), target: "path" },
  { kind: "charge", method: "POST", pattern: new RegExp(`^/workshop/work-orders/${ID}/charges$`), target: "path" },
  { kind: "photo", method: "POST", pattern: new RegExp(`^/workshop/work-orders/${ID}/photos$`), target: "path" },
  { kind: "count", method: "POST", pattern: new RegExp(`^/workshop/stock-counts/${ID}/entries$`), target: "path" },
  { kind: "withdrawal", method: "POST", pattern: /^\/workshop\/withdrawals$/, target: "work_order_id" },
  { kind: "return", method: "POST", pattern: /^\/workshop\/returns$/, target: "work_order_id" },
];

// The only fields of a work order a phone may change offline.
const TEXT_FIELDS = new Set(["work_text", "work_text_based_on", "work_text_edited_at"]);

function jsonOf(body: QueuedBody): Record<string, unknown> | null {
  return body.kind === "json" && body.json !== null && typeof body.json === "object"
    ? (body.json as Record<string, unknown>)
    : null;
}

/** What kind of queueable change this is, and what it belongs to; null
 * when it needs a connection. */
export function classify(method: string, path: string, body: QueuedBody): { kind: QueueKind; target: string } | null {
  const upper = method.toUpperCase();
  for (const rule of RULES) {
    if (rule.method !== upper) continue;
    const match = rule.pattern.exec(path);
    if (!match) continue;
    const json = jsonOf(body);
    if (rule.kind === "text" && (!json || !Object.keys(json).every((key) => TEXT_FIELDS.has(key)) || !("work_text" in json))) {
      return null;
    }
    if (rule.target === "path") return { kind: rule.kind, target: match[1] ?? "" };
    const target = json?.work_order_id;
    return typeof target === "string" ? { kind: rule.kind, target } : null;
  }
  return null;
}

/** The request body as it can be kept in IndexedDB. */
export function toQueuedBody(body: BodyInit | null | undefined): QueuedBody | null {
  if (body === undefined || body === null) return { kind: "none" };
  if (typeof body === "string") {
    try {
      return { kind: "json", json: JSON.parse(body) as unknown };
    } catch {
      return null;
    }
  }
  if (body instanceof FormData) {
    const fields: QueuedField[] = [];
    for (const [name, value] of body.entries()) {
      if (typeof value === "string") fields.push({ name, value });
      else fields.push({ name, file: value, fileName: value.name });
    }
    return { kind: "form", fields };
  }
  return null;
}

/** The fetch options to send a queued change with. */
export function requestOf(entry: QueueEntry): RequestInit {
  const headers: Record<string, string> = { "Idempotency-Key": entry.id };
  if (entry.body.kind === "json") {
    return { method: entry.method, headers, body: JSON.stringify(entry.body.json) };
  }
  if (entry.body.kind === "form") {
    const form = new FormData();
    for (const field of entry.body.fields) {
      if ("file" in field) form.append(field.name, field.file, field.fileName);
      else form.append(field.name, field.value);
    }
    return { method: entry.method, headers, body: form };
  }
  return { method: entry.method, headers };
}

/** A press of the clock gets the time it was made, so that sending it
 * later counts from then. */
export function withPressTime(kind: QueueKind, body: QueuedBody, createdAt: number): QueuedBody {
  if (kind !== "start" && kind !== "pause" && kind !== "complete") return body;
  const json = jsonOf(body) ?? {};
  if ("at" in json) return body;
  return { kind: "json", json: { ...json, at: new Date(createdAt).toISOString() } };
}

/** A text gets the time it was written, so that the later of two
 * concurrent texts wins. */
export function withTextTime(kind: QueueKind, body: QueuedBody, createdAt: number): QueuedBody {
  if (kind !== "text") return body;
  const json = jsonOf(body);
  if (!json || "work_text_edited_at" in json) return body;
  return { kind: "json", json: { ...json, work_text_edited_at: new Date(createdAt).toISOString() } };
}

const LABELS: Record<QueueKind, string> = {
  start: "Påbörja",
  pause: "Pausa",
  complete: "Klar",
  text: "Utfört arbete (text)",
  withdrawal: "Artikel på order",
  return: "Artikel tillbaka",
  charge: "Resa",
  photo: "Foto",
  count: "Inventering",
};

export function entryLabel(entry: Pick<QueueEntry, "kind">): string {
  return LABELS[entry.kind];
}
