import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { Bot, Loader2, MessageSquare, Plus, Send, User } from "lucide-react";
import { useApiClient, useApiQuery } from "../api/query";
import { PATHS } from "../app/navigation";
import type { UserRole } from "../shared/roles";
import AssistantView from "./AssistantView";
import { hasAssistant } from "./assistant";
import type { Conversation } from "./types";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

// The platform administrator's chat: questions answered from documents.
// Each conversation has its own address, /ai/<id>; /ai starts a new one.
function DocumentChat() {
  const { request } = useApiClient();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const conversations = useApiQuery<Conversation[]>("/conversations");
  // The answer to the last message sent, shown until the list has it.
  const [sent, setSent] = useState<Conversation | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  const listed = conversations.data?.find((item) => item.id === conversationId) ?? null;
  const active =
    sent && sent.id === conversationId && (!listed || sent.messages.length > listed.messages.length) ? sent : listed;
  const missing = conversationId !== undefined && conversations.data !== undefined && !active;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [active?.messages.length, sending]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || sending) return;
    setSending(true);
    setError("");
    setInput("");
    try {
      let id = active?.id;
      if (!id) {
        const title = content.length > 45 ? `${content.slice(0, 45)}...` : content;
        const created = (await request("/conversations", { method: "POST", body: JSON.stringify({ title }) })) as Conversation;
        id = created.id;
        setSent(created);
        navigate(`${PATHS.chat}/${encodeURIComponent(id)}`);
      }
      const updated = (await request(`/conversations/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      })) as Conversation;
      setSent(updated);
    } catch (err) {
      setInput(content);
      setError(errorText(err, "Kunde inte skicka meddelandet."));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="chat-layout">
      <aside className="chat-history" aria-label="Tidigare konversationer">
        <button type="button" className="button primary new-chat-button" onClick={() => navigate(PATHS.chat)}>
          <Plus size={18} aria-hidden="true" />
          Ny konversation
        </button>
        <h2 className="chat-history-title">Tidigare konversationer</h2>
        {conversations.error !== null && (
          <p className="notice error">{errorText(conversations.error, "Kunde inte hämta konversationerna.")}</p>
        )}
        {(conversations.data ?? []).map((conversation) => (
          <button
            key={conversation.id}
            type="button"
            className={`conversation-item ${conversation.id === conversationId ? "selected" : ""}`}
            aria-current={conversation.id === conversationId ? "page" : undefined}
            onClick={() => {
              setError("");
              navigate(`${PATHS.chat}/${encodeURIComponent(conversation.id)}`);
            }}
          >
            <MessageSquare size={16} aria-hidden="true" />
            <span>{conversation.title}</span>
          </button>
        ))}
      </aside>

      <div className="chat-main">
        <div className="page-heading">
          <div>
            <h1>AI-assistent</h1>
            <p>Ställ tekniska frågor och få svar baserade på er dokumentation.</p>
          </div>
        </div>

        <div className="messages-area">
          {missing ? (
            <p className="notice error">Konversationen finns inte.</p>
          ) : (
            !active && (
              <div className="chat-welcome">
                <Bot size={48} aria-hidden="true" />
                <h2>Vad kan jag hjälpa dig med?</h2>
                <p>Ställ en fråga om era maskiner, manualer eller tekniska dokument.</p>
              </div>
            )
          )}

          {active?.messages.map((message) => (
            <div key={message.id} className={`message-row ${message.role}`}>
              <div className="message-avatar" aria-hidden="true">
                {message.role === "assistant" ? <Bot size={19} /> : <User size={19} />}
              </div>
              <div className="message-bubble">
                <div className="message-role">{message.role === "assistant" ? "AI-assistent" : "Du"}</div>
                <div className="message-content">{message.content}</div>
              </div>
            </div>
          ))}

          {sending && (
            <div className="message-row assistant">
              <div className="message-avatar" aria-hidden="true">
                <Bot size={19} />
              </div>
              <div className="message-bubble">
                <div className="message-role">AI-assistent</div>
                <div className="loading-message">
                  <Loader2 size={17} className="spinner" aria-hidden="true" />
                  Tänker...
                </div>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}

        <form className="chat-input-area" onSubmit={(event) => void send(event)}>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Skriv din fråga här..."
            aria-label="Din fråga"
            rows={2}
            disabled={sending || missing}
          />
          <button type="submit" className="button primary" disabled={sending || missing || !input.trim()} aria-label="Skicka meddelande">
            <Send size={19} aria-hidden="true" />
          </button>
        </form>
        <p className="chat-disclaimer">AI-svar kan innehålla fel. Kontrollera alltid viktig teknisk information.</p>
      </div>
    </div>
  );
}

// /ai: the business assistant for the workshop roles (Dagens
// prioriteringar, quick questions, answers from live data with sources);
// the document chat for a platform administrator, who has no company data.
function ChatPage({ role }: { role: UserRole }) {
  if (!hasAssistant(role)) return <DocumentChat />;
  return (
    <div className="page assistant-page">
      <div className="page-heading">
        <div>
          <h1>Assistent</h1>
          <p>Dagens läge och svar ur era egna data, med länkar till källorna.</p>
        </div>
      </div>
      <AssistantView role={role} />
    </div>
  );
}

export default ChatPage;
