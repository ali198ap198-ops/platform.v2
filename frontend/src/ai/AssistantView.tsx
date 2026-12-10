import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { CloudOff, Loader2, Send } from "lucide-react";
import { useApiClient } from "../api/query";
import { useOffline } from "../offline/OfflineContext";
import type { UserRole } from "../shared/roles";
import BriefingPanel, { SourceLinks } from "./BriefingPanel";
import ProposalCard from "./ProposalCard";
import { ASK_PARAM, OFFLINE_TEXT, answerBlocks, answerNotice, historyFor, proposalHints, quickQuestions, type AssistantAnswer, type ChatEntry } from "./assistant";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** An answer's text: "## " lines as headings, "- " lines as lists. */
function AnswerText({ text }: { text: string }) {
  return (
    <div className="assistant-text">
      {answerBlocks(text).map((block, index) =>
        block.kind === "heading" ? (
          <h3 key={index}>{block.text}</h3>
        ) : block.kind === "list" ? (
          <ul key={index}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>{block.text}</p>
        ),
      )}
    </div>
  );
}

type Props = {
  role: UserRole;
  showBriefing?: boolean;
  // Replaces the role's quick questions; onAsk lets the caller ask too.
  questions?: readonly string[];
  askRef?: { current: ((question: string) => void) | null };
};

/** The business assistant: Dagens prioriteringar, quick questions for the
 * role and questions on live data, with the sources as links. */
function AssistantView({ role, showBriefing = true, questions, askRef }: Props) {
  const { request } = useApiClient();
  const { online } = useOffline();
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  // /ai?fraga=... (from "Fråga assistenten om detta" on another page) puts
  // the question in the box, ready to send.
  const [params] = useSearchParams();
  const [input, setInput] = useState(() => params.get(ASK_PARAM) ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [entries.length, sending]);

  async function ask(text: string) {
    const content = text.trim();
    if (!content || sending || !online) return;
    setSending(true);
    setError("");
    setInput("");
    const history = historyFor(entries);
    setEntries((previous) => [...previous, { role: "user", content }]);
    try {
      const answer = (await request("/assistant/ask", {
        method: "POST",
        body: JSON.stringify({ question: content, history }),
      })) as AssistantAnswer;
      setEntries((previous) => [...previous, { role: "assistant", content: answer.answer, answer }]);
    } catch (err) {
      setEntries((previous) => previous.slice(0, -1));
      setInput(content);
      setError(errorText(err, "Assistenten kunde inte svara."));
    } finally {
      setSending(false);
    }
  }

  useEffect(() => {
    if (!askRef) return;
    askRef.current = (text: string) => void ask(text);
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(input);
  }

  return (
    <div className="assistant">
      {showBriefing && <BriefingPanel onAsk={(text) => void ask(text)} />}

      {!online && (
        <p className="assistant-offline" role="status">
          <CloudOff size={15} aria-hidden="true" />
          {OFFLINE_TEXT}
        </p>
      )}

      <div className="assistant-quick" aria-label="Snabbfrågor">
        {(questions ?? quickQuestions(role)).map((text) => (
          <button key={text} type="button" className="quick-question" onClick={() => void ask(text)} disabled={!online || sending}>
            {text}
          </button>
        ))}
      </div>

      {proposalHints(role).length > 0 && (
        <p className="assistant-hint">
          Assistenten kan också förbereda åtgärder som du godkänner, t.ex. "{proposalHints(role).join('" eller "')}".
        </p>
      )}

      <div className="assistant-messages" aria-live="polite">
        {entries.map((entry, index) =>
          entry.role === "user" ? (
            <p key={index} className="assistant-question">
              {entry.content}
            </p>
          ) : (
            <div key={index} className="assistant-answer">
              {answerNotice(entry.answer) && <p className="notice warning">{answerNotice(entry.answer)}</p>}
              {entry.answer.refused.map((text) => (
                <p key={text} className="notice">
                  {text}
                </p>
              ))}
              <AnswerText text={entry.content} />
              <SourceLinks sources={entry.answer.sources} />
              {entry.answer.proposals.map((proposal) => (
                <ProposalCard key={proposal.id} proposal={proposal} />
              ))}
            </div>
          ),
        )}
        {sending && (
          <p className="muted assistant-thinking">
            <Loader2 size={15} className="spinner" aria-hidden="true" />
            Hämtar fakta...
          </p>
        )}
        <div ref={endRef} />
      </div>

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <form className="assistant-input" onSubmit={submit}>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={online ? "Fråga om jobb, lager, kunder eller manualer..." : "Kräver uppkoppling"}
          aria-label="Din fråga"
          rows={2}
          disabled={sending || !online}
        />
        <button type="submit" className="button primary" disabled={sending || !online || !input.trim()} aria-label="Skicka fråga">
          <Send size={16} aria-hidden="true" />
        </button>
      </form>
      <p className="assistant-disclaimer">Siffror och länkar kommer direkt ur systemet. Assistenten ändrar inget utan ditt godkännande.</p>
    </div>
  );
}

export default AssistantView;
