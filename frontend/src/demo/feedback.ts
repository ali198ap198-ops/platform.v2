// Feedback for the developer, as backend/app/feedback answers it. The
// demo has one company, so the administrator sees all of it.

import { Fail, TENANT_ID, has, newId, notFound, nowIso, type Body, type State, type User } from "./core.ts";

const KINDS = ["problem", "idea", "question"] as const;
const STATUSES = ["new", "done"] as const;
const MAX_PER_HOUR = 30;

type Picture = { dataUrl: string; width: number; height: number };

export type DemoFeedback = {
  id: string;
  tenant_id: string;
  user_id: string;
  created_at: string;
  kind: string;
  message: string;
  page: string | null;
  role: string;
  app_version: string | null;
  user_agent: string | null;
  screen: string | null;
  image_width: number | null;
  image_height: number | null;
  status: string;
  handled_at: string | null;
  handled_by: string | null;
  note: string | null;
};

// Kept beside the other tables without changing the state's version, so
// data saved before this existed stays.
type WithFeedback = State & { feedback?: DemoFeedback[]; feedbackImages?: Record<string, string> };

function table(state: State): DemoFeedback[] {
  const extended = state as WithFeedback;
  extended.feedback ??= [];
  return extended.feedback;
}

function images(state: State): Record<string, string> {
  const extended = state as WithFeedback;
  extended.feedbackImages ??= {};
  return extended.feedbackImages;
}

function field(body: Body, name: string, max: number): string | null {
  const value = typeof body[name] === "string" ? (body[name] as string).trim() : "";
  return value.slice(0, max) || null;
}

function own(item: DemoFeedback, state: State) {
  return {
    id: item.id, created_at: item.created_at, kind: item.kind, message: item.message, page: item.page,
    has_image: Boolean(images(state)[item.id]), status: item.status, handled_at: item.handled_at, note: item.note,
  };
}

function full(item: DemoFeedback, state: State) {
  const sender = state.users.find((user) => user.id === item.user_id);
  return {
    ...own(item, state), tenant_id: item.tenant_id, tenant_name: "Demoverkstad", user_id: item.user_id,
    user_email: sender?.email ?? "", role: item.role, app_version: item.app_version, user_agent: item.user_agent,
    screen: item.screen, image_width: item.image_width, image_height: item.image_height, handled_by: item.handled_by,
  };
}

export function sendFeedback(state: State, user: User, body: Body, picture: Picture | null) {
  const kind = typeof body.kind === "string" ? body.kind : "problem";
  if (!(KINDS as readonly string[]).includes(kind)) {
    throw new Fail(422, [{ loc: ["body", "kind"], msg: "Input should be 'problem', 'idea' or 'question'", type: "literal_error" }]);
  }
  const raw = typeof body.message === "string" ? body.message : "";
  if (raw.length > 4000) throw new Fail(422, [{ loc: ["body", "message"], msg: "String should have at most 4000 characters", type: "string_too_long" }]);
  const message = raw.trim();
  if (!message) throw new Fail(422, "Skriv vad som hände eller vad du önskar.");
  const hourAgo = Date.now() - 60 * 60 * 1000;
  if (table(state).filter((item) => item.user_id === user.id && Date.parse(item.created_at) >= hourAgo).length >= MAX_PER_HOUR) {
    throw new Fail(429, "Du har skickat mycket feedback den senaste timmen. Försök igen om en stund.");
  }
  const item: DemoFeedback = {
    id: newId(), tenant_id: TENANT_ID, user_id: user.id, created_at: nowIso(), kind, message,
    page: field(body, "page", 300), role: user.role, app_version: field(body, "app_version", 64),
    user_agent: typeof navigator === "undefined" ? null : navigator.userAgent.slice(0, 500),
    screen: field(body, "screen", 32), image_width: picture?.width ?? null, image_height: picture?.height ?? null,
    status: "new", handled_at: null, handled_by: null, note: null,
  };
  table(state).push(item);
  if (picture) images(state)[item.id] = picture.dataUrl;
  return own(item, state);
}

const newestFirst = (a: DemoFeedback, b: DemoFeedback) => b.created_at.localeCompare(a.created_at);

export function myFeedback(state: State, user: User) {
  return table(state).filter((item) => item.user_id === user.id).sort(newestFirst).slice(0, 20).map((item) => own(item, state));
}

export function listFeedback(state: State, query: URLSearchParams) {
  const status = query.get("status");
  const before = query.get("before");
  const limit = Math.min(Math.max(Number(query.get("limit") ?? 50) || 50, 1), 200);
  return table(state)
    .filter((item) => (!status || item.status === status) && (!before || item.created_at < before))
    .sort(newestFirst)
    .slice(0, limit)
    .map((item) => full(item, state));
}

export function countFeedback(state: State) {
  return { new: table(state).filter((item) => item.status === "new").length };
}

export function updateFeedback(state: State, user: User, id: string, body: Body) {
  const item = table(state).find((each) => each.id === id);
  if (!item) throw new Fail(404, "Feedbacken finns inte.");
  const status = body.status;
  if (status !== undefined && status !== null) {
    if (!(STATUSES as readonly string[]).includes(String(status))) {
      throw new Fail(422, [{ loc: ["body", "status"], msg: "Input should be 'new' or 'done'", type: "literal_error" }]);
    }
    if (status !== item.status) {
      item.status = String(status);
      item.handled_at = status === "done" ? nowIso() : null;
      item.handled_by = status === "done" ? user.id : null;
    }
  }
  if (has(body, "note")) item.note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) || null : null;
  return full(item, state);
}

export function feedbackImage(state: State, user: User, id: string, mayRead: boolean): string {
  const item = table(state).find((each) => each.id === id);
  const data = item && (mayRead || item.user_id === user.id) ? images(state)[item.id] : undefined;
  if (!data) throw notFound("Feedback");
  return data;
}
