// Feedback for the developer: what is sent with it, and how it is shown.
// Pure, so tests/feedback.test.ts can check it. Mirrors
// backend/app/feedback/router.py.

import type { UserRole } from "../shared/roles.ts";

export type FeedbackKind = "problem" | "idea" | "question";
export type FeedbackStatus = "new" | "done";

export const FEEDBACK_KINDS: readonly FeedbackKind[] = ["problem", "idea", "question"];

export const KIND_SHORT: Record<FeedbackKind, string> = { problem: "Fel", idea: "Förslag", question: "Fråga" };

export const STATUS_LABELS: Record<FeedbackStatus, string> = { new: "Ny", done: "Åtgärdad" };

export const MAX_MESSAGE = 4000;

export type OwnFeedback = {
  id: string;
  created_at: string;
  kind: FeedbackKind;
  message: string;
  page: string | null;
  has_image: boolean;
  status: FeedbackStatus;
  handled_at: string | null;
  note: string | null;
};

export type Feedback = OwnFeedback & {
  tenant_id: string | null;
  tenant_name: string | null;
  user_id: string;
  user_email: string;
  role: string;
  app_version: string | null;
  user_agent: string | null;
  screen: string | null;
  image_width: number | null;
  image_height: number | null;
  handled_by: string | null;
};

/** What the app fills in by itself, so the developer can find the problem. */
export type FeedbackContext = {
  page: string;
  role: UserRole;
  appVersion: string;
  userAgent: string;
  screen: string;
};

export type FeedbackDraft = {
  kind: FeedbackKind;
  message: string;
  image: Blob | null;
  imageName?: string;
};

/** The fields of POST /feedback, in order. The browser itself is sent as
 * the User-Agent header. */
export function feedbackFields(draft: FeedbackDraft, context: FeedbackContext): [string, string][] {
  return [
    ["kind", draft.kind],
    ["message", draft.message.trim()],
    ["page", context.page.slice(0, 300)],
    ["app_version", context.appVersion.slice(0, 64)],
    ["screen", context.screen.slice(0, 32)],
  ];
}

export function canSend(draft: FeedbackDraft): boolean {
  const length = draft.message.trim().length;
  return length > 0 && length <= MAX_MESSAGE;
}

/** "Chrome 131 på Android": enough to reproduce, readable for a person. */
export function describeBrowser(userAgent: string | null | undefined): string {
  if (!userAgent) return "Okänd webbläsare";
  const version = (pattern: RegExp) => userAgent.match(pattern)?.[1];
  let browser = "Okänd webbläsare";
  const edge = version(/Edg(?:A|iOS)?\/(\d+)/);
  const firefox = version(/(?:Firefox|FxiOS)\/(\d+)/);
  const chrome = version(/(?:Chrome|CriOS)\/(\d+)/);
  const safari = /Safari\//.test(userAgent) ? version(/Version\/(\d+(?:\.\d+)?)/) : undefined;
  if (edge) browser = `Edge ${edge}`;
  else if (firefox) browser = `Firefox ${firefox}`;
  else if (chrome) browser = `Chrome ${chrome}`;
  else if (safari) browser = `Safari ${safari}`;

  let system = "";
  if (/iPhone|iPad|iPod/.test(userAgent)) system = /iPad/.test(userAgent) ? "iPad" : "iPhone";
  else if (/Android/.test(userAgent)) system = "Android";
  else if (/Windows/.test(userAgent)) system = "Windows";
  else if (/Mac OS X|Macintosh/.test(userAgent)) system = "Mac";
  else if (/Linux/.test(userAgent)) system = "Linux";
  return system ? `${browser} på ${system}` : browser;
}

/** The list for an administrator: one status, or all. */
export function feedbackListPath(status: FeedbackStatus | null): string {
  return status ? `/feedback?status=${status}` : "/feedback";
}

export function feedbackImagePath(id: string): string {
  return `/feedback/${encodeURIComponent(id)}/image`;
}
