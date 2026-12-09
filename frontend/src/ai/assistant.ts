// The business assistant (backend/app/services/assistant): what it
// answers, and the pure rules the views use. Pure, so
// tests/assistant.test.ts can check it.

import { WORKSHOP_ROLES, can, worksInTheField, type UserRole } from "../shared/roles.ts";

export type SourceKind = "work_order" | "part" | "stock_count" | "reconciliation" | "machine" | "customer" | "document";

// route: where it opens for the signed-in role (from the backend); null
// when the role has no page for it.
export type Source = { kind: SourceKind; id: string; label: string; route: string | null };

export type BriefingItem = {
  key: string;
  severity: "high" | "normal" | "info";
  title: string;
  detail: string;
  question: string;
  source: Source | null;
};

export type Briefing = { generated_at: string; items: BriefingItem[] };

export type ToolFacts = { tool: string; title: string; facts: string[]; sources: Source[] };

export type AssistantAnswer = {
  answer: string;
  // ai: the model worded the facts; rules: no model configured;
  // fallback: the model did not answer, the facts are shown instead.
  mode: "ai" | "rules" | "fallback";
  notice: string | null;
  refused: string[];
  facts: ToolFacts[];
  sources: Source[];
  model: string | null;
};

export const OFFLINE_TEXT = "Kräver uppkoppling. Assistenten svarar när du är online igen.";

/** Whether the role has the business assistant (workshop roles with use_ai;
 * a platform administrator has no tenant data). */
export function hasAssistant(role: UserRole): boolean {
  return WORKSHOP_ROLES.includes(role) && can(role, "use_ai");
}

/** Quick questions for the role, the most useful first. */
export function quickQuestions(role: UserRole): string[] {
  const questions = ["Vad ska jag ta tag i först idag?"];
  if (can(role, "invoice")) questions.push("Vilka jobb väntar på fakturering?");
  if (can(role, "manage_work_orders")) questions.push("Vilka ordrar är försenade eller otilldelade?");
  if (can(role, "manage_parts") || can(role, "count_stock") || can(role, "invoice")) {
    questions.push("Vad behöver inventeras eller beställas?");
  }
  if (worksInTheField(role)) questions.push("Vad saknas i min servicebil?");
    return questions;
}

export const ASK_PARAM = "fraga";

/** The assistant page, asking `question` when it opens. */
export function askPath(question: string): string {
  return `/ai?${ASK_PARAM}=${encodeURIComponent(question)}`;
}

/** The day's recommendation, or a calm word when no model answered. */
export function briefingNotice(summary: string | null): string {
  return summary ?? "AI-motorn svarar inte just nu. Punkterna gäller ändå: de räknas fram utan AI.";
}

const SEVERITY_LABELS: Record<BriefingItem["severity"], string> = { high: "Viktigt", normal: "Att göra", info: "Info" };

export function severityLabel(severity: BriefingItem["severity"]): string {
  return SEVERITY_LABELS[severity];
}

/** How many items need attention: the count on the assistant button. */
export function urgentCount(briefing: Briefing | undefined): number {
  return briefing ? briefing.items.filter((item) => item.severity === "high").length : 0;
}

/** The text shown under an answer: the notice when the model did not word it. */
export function answerNotice(answer: AssistantAnswer): string | null {
  return answer.mode === "ai" ? null : answer.notice;
}

export type ChatEntry =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; answer: AssistantAnswer };

/** The conversation as the backend's model reads it: the last few turns. */
export function historyFor(entries: ChatEntry[], max = 10): { role: "user" | "assistant"; content: string }[] {
  return entries.slice(-max).map((entry) => ({ role: entry.role, content: entry.content }));
}

export type AnswerBlock = { kind: "heading" | "text"; text: string } | { kind: "list"; items: string[] };

/** The answer's text in blocks: "## " (or "**...**") lines are headings,
 * "- " and "* " lines list items, other lines paragraphs. Plain text, never
 * HTML, so a model's answer cannot inject markup. */
export function answerBlocks(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,4}\s+(.*)$/.exec(line) ?? /^\*\*(.+)\*\*:?$/.exec(line);
    const item = /^[-*•]\s+(.*)$/.exec(line);
    if (heading) blocks.push({ kind: "heading", text: heading[1] ?? "" });
    else if (item) {
      const last = blocks.at(-1);
      if (last?.kind === "list") last.items.push(item[1] ?? "");
      else blocks.push({ kind: "list", items: [item[1] ?? ""] });
    } else blocks.push({ kind: "text", text: line });
  }
  return blocks;
}
