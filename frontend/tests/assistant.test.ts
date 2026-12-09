// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  OFFLINE_TEXT,
  canDecide,
  opensAsPanel,
  proposalHints,
  proposalOutcome,
  answerBlocks,
  askPath,
  briefingNotice,
  answerNotice,
  hasAssistant,
  historyFor,
  quickQuestions,
  severityLabel,
  urgentCount,
  type AssistantAnswer,
  type Briefing,
  type ChatEntry,
  type Proposal,
} from "../src/ai/assistant.ts";

const answer = (mode: AssistantAnswer["mode"], notice: string | null = null): AssistantAnswer => ({
  answer: "## Fakturering\n- Ofakturerat värde totalt: 1 868,75 kr exkl. moms",
  mode,
  notice,
  refused: [],
  facts: [],
  sources: [],
  proposals: [],
  model: null,
});

const proposal = (status: Proposal["status"], extra: Partial<Proposal> = {}): Proposal => ({
  id: "p1",
  kind: "stock_count",
  status,
  title: "Skapa riktad kontrollinventering",
  summary: "En inventering av 1 artikel.",
  preview: [{ label: "ART-1 Slang", value: "-2 st på Huvudlager" }],
  sources: [],
  expires_at: "2026-12-10T10:00:00Z",
  result: null,
  ...extra,
});

describe("who has the assistant", () => {
  it("is every workshop role with use_ai, never a viewer or the platform", () => {
    assert.deepEqual(
      (["customer_admin", "office", "warehouse", "technician", "viewer", "platform_admin"] as const).filter(hasAssistant),
      ["customer_admin", "office", "warehouse", "technician"],
    );
  });
});

describe("quick questions per role", () => {
  it("asks the office about invoicing and planning", () => {
    assert.deepEqual(quickQuestions("office"), [
      "Vad ska jag ta tag i först idag?",
      "Vilka jobb väntar på fakturering?",
      "Vilka ordrar är försenade eller otilldelade?",
      "Vad behöver inventeras eller beställas?",
    ]);
  });

  it("never offers a technician an office question", () => {
    const questions = quickQuestions("technician");
    assert.equal(questions[0], "Vad ska jag ta tag i först idag?");
    assert.ok(questions.includes("Vad saknas i min servicebil?"));
    assert.ok(!questions.some((question) => /faktur|försenade|beställas/i.test(question)));
  });

  it("asks the warehouse what to count or order, and offers a targeted count", () => {
    assert.ok(quickQuestions("warehouse").includes("Vad behöver inventeras eller beställas?"));
    assert.ok(quickQuestions("warehouse").includes("Skapa kontrollinventering för negativa saldon"));
    assert.ok(!quickQuestions("technician").includes("Skapa kontrollinventering för negativa saldon"));
  });
});

describe("handing a question to the assistant", () => {
  it("opens the assistant page with the question", () => {
    assert.equal(askPath("Vad behöver beställas?"), "/ai?fraga=Vad%20beh%C3%B6ver%20best%C3%A4llas%3F");
  });

  it("keeps the priorities when no model gives a recommendation", () => {
    assert.equal(briefingNotice("Fakturera först."), "Fakturera först.");
    assert.match(briefingNotice(null), /utan AI/);
  });
});

describe("Dagens prioriteringar", () => {
  const briefing: Briefing = {
    generated_at: "2026-12-09T08:00:00Z",
    items: [
      { key: "billing", severity: "high", title: "2 jobb väntar", detail: "", question: "", source: null },
      { key: "late", severity: "high", title: "1 försenad order", detail: "", question: "", source: null },
      { key: "below_min", severity: "normal", title: "3 artiklar", detail: "", question: "", source: null },
    ],
  };

  it("counts the urgent items for the button", () => {
    assert.equal(urgentCount(briefing), 2);
    assert.equal(urgentCount(undefined), 0);
  });

  it("labels the severity calmly", () => {
    assert.deepEqual(["high", "normal", "info"].map((s) => severityLabel(s as "high")), ["Viktigt", "Att göra", "Info"]);
  });
});

describe("answers and offline", () => {
  it("shows the notice only when the model did not word the answer", () => {
    assert.equal(answerNotice(answer("ai", "x")), null);
    assert.equal(answerNotice(answer("fallback", "AI-motorn svarar inte just nu.")), "AI-motorn svarar inte just nu.");
    assert.equal(answerNotice(answer("rules", "Regelbaserat läge")), "Regelbaserat läge");
  });

  it("says that the assistant needs a connection", () => {
    assert.match(OFFLINE_TEXT, /Kräver uppkoppling/);
  });

  it("sends the last turns as history", () => {
    const entries: ChatEntry[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b", answer: answer("rules") },
      { role: "user", content: "c" },
    ];
    assert.deepEqual(historyFor(entries, 2), [
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
  });

  it("shows the facts as headings and lists, never as markup", () => {
    assert.deepEqual(answerBlocks("## Fakturering\n- Klara jobb: 1\n- Totalt: 1 868,75 kr\n\nFakturera <b>först</b>."), [
      { kind: "heading", text: "Fakturering" },
      { kind: "list", items: ["Klara jobb: 1", "Totalt: 1 868,75 kr"] },
      { kind: "text", text: "Fakturera <b>först</b>." },
    ]);
  });
});

describe("proposal cards", () => {
  const before = new Date("2026-12-09T12:00:00Z");

  it("can be approved or cancelled only while pending, online and not expired", () => {
    assert.equal(canDecide(proposal("pending"), true, before), true);
    assert.equal(canDecide(proposal("pending"), false, before), false);
    assert.equal(canDecide(proposal("executed"), true, before), false);
    assert.equal(canDecide(proposal("cancelled"), true, before), false);
    assert.equal(canDecide(proposal("pending"), true, new Date("2026-12-11T00:00:00Z")), false);
  });

  it("confirms what was done, with a link to it", () => {
    const result = { kind: "stock_count", id: "c1", label: "Inventering Kontroll", route: "/lager/inventering?inventering=c1" } as const;
    assert.equal(proposalOutcome(proposal("executed", { result })), "Klart: Inventering Kontroll");
    assert.equal(proposalOutcome(proposal("cancelled")), "Förslaget avbröts. Inget ändrades.");
    assert.equal(proposalOutcome(proposal("pending")), null);
  });

  it("suggests only the actions the role may approve", () => {
    assert.deepEqual(proposalHints("technician"), ["Skriv servicerapport för order 1005: bytt slang, provkört ok"]);
    assert.equal(proposalHints("office").length, 2);
    assert.ok(!proposalHints("warehouse").some((hint) => hint.startsWith("Skapa arbetsorder")));
  });
});

describe("the assistant beside the page", () => {
  it("opens as a panel on a computer and as a page on a phone", () => {
    assert.equal(opensAsPanel(1280), true);
    assert.equal(opensAsPanel(390), false);
  });
});
