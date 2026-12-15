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

export type LivePoint = BriefingItem;

export type LiveMachine = {
  id: string;
  label: string;
  status: "ok" | "bevaka" | "byt_snart";
  reason: string;
  jobs_12m: number;
  hours_12m: number;
  pickup: { hours: number; basis: "maskin" | "modell" | "schablon"; text: string };
  in_stock: { article_number: string; name: string; quantity: number; unit: string }[];
  // The same fault description several times in 12 months.
  recurring?: { text: string; times: number }[];
  // Days to get a replacement: 0 when in stock, a registered lead time, or
  // missing_data (never a guess). Null for machines that are OK.
  procurement?: { days: number | null; missing_data: boolean; text: string } | null;
  source?: Source;
  // Only for roles that see prices (never a technician).
  cost_12m?: number;
};

// The real-time state from backend/app/services/assistant_ops.py.
export type LiveState = {
  generated_at: string;
  today: LivePoint[];
  stock: {
    erp: { available: boolean; note: string };
    counts: {
      negative: number;
      below_min: number;
      count_diffs: number;
      order_shortages: number;
      erp_diffs: number;
      high_usage?: number;
      shrinkage?: number;
    };
    total: number;
    items: { kind: string; text: string; source: Source }[];
  };
  machines: { counts: Record<LiveMachine["status"], number>; items: LiveMachine[] };
  sees_prices: boolean;
};

export type Briefing = { generated_at: string; items: BriefingItem[]; live?: LiveState };

/** The four live questions on the assistant page for an office or
 * manager role. */
export const LIVE_QUESTIONS = [
  "Vad ska jag ta tag i först idag?",
  "Vilka lageravvikelser har vi mot företagets saldo just nu?",
  "Vilka maskiner bör bytas ut snart?",
  "Hur lång tid tar det att hämta in och åtgärda mest kritiska maskinen?",
] as const;

/** The live questions for the role, most useful first: the office and the
 * manager get money and machines, the warehouse stock, the technician the
 * day's jobs and the van. Never a question about prices to a technician. */
export function liveQuestions(role: UserRole): string[] {
  if (can(role, "invoice")) {
    return [LIVE_QUESTIONS[0], "Vilka jobb väntar på fakturering?", LIVE_QUESTIONS[1], LIVE_QUESTIONS[2], LIVE_QUESTIONS[3]];
  }
  if (can(role, "manage_parts")) {
    return [LIVE_QUESTIONS[0], LIVE_QUESTIONS[1], "Vad behöver beställas?", "Vilka artiklar har ovanligt högt uttag eller svinn?"];
  }
  return [LIVE_QUESTIONS[0], "Vad saknas i min servicebil?", LIVE_QUESTIONS[2], LIVE_QUESTIONS[3]];
}

export type LiveFigure = { key: string; label: string; value: number; alert: boolean };

/** The figures in "Dagens läge & realtidsavvikelser", in reading order. */
export function liveFigures(live: LiveState): LiveFigure[] {
  const c = live.stock.counts;
  return [
    { key: "stock", label: "Lageravvikelser", value: live.stock.total, alert: live.stock.total > 0 },
    { key: "negative", label: "Negativa saldon", value: c.negative, alert: c.negative > 0 },
    { key: "shortage", label: "Brist mot ordrar", value: c.order_shortages, alert: c.order_shortages > 0 },
    { key: "usage", label: "Ovanligt uttag/svinn", value: (c.high_usage ?? 0) + (c.shrinkage ?? 0), alert: (c.high_usage ?? 0) + (c.shrinkage ?? 0) > 0 },
    { key: "replace", label: "Maskiner att byta", value: live.machines.counts.byt_snart, alert: live.machines.counts.byt_snart > 0 },
    { key: "watch", label: "Att bevaka", value: live.machines.counts.bevaka, alert: false },
  ];
}

/** How often the box refreshes while the page is open and online. */
export const LIVE_REFRESH_MS = 60_000;

export type ToolFacts = { tool: string; title: string; facts: string[]; sources: Source[] };

export type Proposal = {
  id: string;
  kind: "stock_count" | "work_order" | "work_text";
  status: "pending" | "executed" | "cancelled";
  title: string;
  summary: string;
  // Exactly what will be created or changed.
  preview: { label: string; value: string }[];
  sources: Source[];
  expires_at: string;
  // What was created or changed, once executed.
  result: Source | null;
};

export type ExecuteResult = { status: "executed" | "already_executed"; message: string; proposal: Proposal };

export type AssistantAnswer = {
  answer: string;
  // ai: the model worded the facts; rules: no model configured;
  // fallback: the model did not answer, the facts are shown instead.
  mode: "ai" | "rules" | "fallback";
  notice: string | null;
  refused: string[];
  facts: ToolFacts[];
  sources: Source[];
  proposals: Proposal[];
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
  if (can(role, "count_stock")) questions.push("Skapa kontrollinventering för negativa saldon");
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

/** Examples of actions the role can ask the assistant to prepare. */
export function proposalHints(role: UserRole): string[] {
  const hints: string[] = [];
  if (can(role, "manage_work_orders")) hints.push("Skapa arbetsorder för MK-1042: läckande hydraulslang");
  if (can(role, "work_on_jobs") || can(role, "manage_work_orders")) {
    hints.push("Skriv servicerapport för order 1005: bytt slang, provkört ok");
  }
  return hints;
}

/** Whether "Godkänn och utför" and "Avbryt" can be pressed. */
export function canDecide(proposal: Proposal, online: boolean, now: Date = new Date()): boolean {
  return online && proposal.status === "pending" && new Date(proposal.expires_at) > now;
}

/** What the card says once the proposal is decided. */
export function proposalOutcome(proposal: Proposal): string | null {
  if (proposal.status === "cancelled") return "Förslaget avbröts. Inget ändrades.";
  if (proposal.status === "executed") return proposal.result ? `Klart: ${proposal.result.label}` : "Klart.";
  return null;
}

// The assistant beside the page is for computers; on a phone the button
// opens the assistant page instead, so the panel never covers the
// technician's job.
export const PANEL_MIN_WIDTH = 900;

export function opensAsPanel(viewportWidth: number): boolean {
  return viewportWidth >= PANEL_MIN_WIDTH;
}
