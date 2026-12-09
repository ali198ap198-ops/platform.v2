import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowRight, Sparkles } from "lucide-react";
import { useApiClient, useApiQuery } from "../api/query";
import { useOffline } from "../offline/OfflineContext";
import { askPath, briefingNotice, severityLabel, type Briefing, type Source } from "./assistant";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** The objects an answer is based on, as links to verify them; the backend
 * gives each its route for the user's role, or none (shown as text). */
export function SourceLinks({ sources }: { sources: Source[] }) {
  if (!sources.length) return null;
  return (
    <ul className="assistant-sources" aria-label="Källor">
      {sources.map((source) => (
        <li key={`${source.kind}:${source.id}`}>
          {source.route ? <Link to={source.route}>{source.label}</Link> : <span>{source.label}</span>}
        </li>
      ))}
    </ul>
  );
}

type Props = {
  // Asks the assistant; left out, the question opens the assistant page.
  onAsk?: (question: string) => void;
};

/** Dagens prioriteringar: computed by the backend without AI, so it shows
 * also when no model runs; offline it shows what it showed last. */
function BriefingPanel({ onAsk }: Props) {
  const briefing = useApiQuery<Briefing>("/assistant/briefing");
  const { online } = useOffline();
  const { request } = useApiClient();
  const navigate = useNavigate();
  const status = useApiQuery<{ provider: string }>("/assistant/status");
  const [summary, setSummary] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const ask = onAsk ?? ((question: string) => navigate(askPath(question)));

  async function summarize() {
    setSummarizing(true);
    try {
      const result = (await request("/assistant/briefing/summary")) as { summary: string | null };
      setSummary(briefingNotice(result.summary));
    } catch {
      setSummary(briefingNotice(null));
    } finally {
      setSummarizing(false);
    }
  }

  return (
    <section className="briefing card" aria-label="Dagens prioriteringar">
      <div className="briefing-heading">
        <h2>Dagens prioriteringar</h2>
        {online && status.data && status.data.provider !== "none" && summary === null && (
          <button type="button" className="button ghost small" onClick={() => void summarize()} disabled={summarizing}>
            <Sparkles size={14} aria-hidden="true" />
            {summarizing ? "Sammanfattar..." : "Dagsrekommendation"}
          </button>
        )}
      </div>
      {briefing.error !== null && !briefing.data && (
        <p className="notice error">{errorText(briefing.error, "Kunde inte hämta dagens läge.")}</p>
      )}
      {!briefing.data && briefing.error === null && <p className="muted">Hämtar...</p>}
      {summary && <p className="briefing-summary">{summary}</p>}
      <ol className="briefing-list">
        {briefing.data?.items.map((item) => (
          <li key={item.key} className={`briefing-item ${item.severity}`}>
            <div className="briefing-main">
              <span className={`briefing-badge ${item.severity}`}>{severityLabel(item.severity)}</span>
              <strong>{item.title}</strong>
              <span className="briefing-detail">{item.detail}</span>
            </div>
            <div className="briefing-actions">
              {item.source?.route && (
                <Link to={item.source.route}>
                  {item.source.label}
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              )}
              <button type="button" className="link-button" onClick={() => ask(item.question)} disabled={!online}>
                {online ? "Fråga assistenten om detta" : "Fråga assistenten (kräver uppkoppling)"}
              </button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default BriefingPanel;
