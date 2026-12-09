import { useState } from "react";
import { Link } from "react-router";
import { Check, X } from "lucide-react";
import { useApiClient } from "../api/query";
import { useOffline } from "../offline/OfflineContext";
import { canDecide, proposalOutcome, type ExecuteResult, type Proposal } from "./assistant";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** An action the assistant prepared: exactly what will happen. Nothing
 * changes until "Godkänn och utför"; the backend checks everything again. */
function ProposalCard({ proposal: initial }: { proposal: Proposal }) {
  const { request } = useApiClient();
  const { online } = useOffline();
  const [proposal, setProposal] = useState(initial);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function decide(action: "execute" | "cancel") {
    setWorking(true);
    setError("");
    try {
      const answer = await request(`/assistant/proposals/${encodeURIComponent(proposal.id)}/${action}`, { method: "POST" });
      if (action === "execute") {
        const done = answer as ExecuteResult;
        setProposal(done.proposal);
        setMessage(done.message);
      } else {
        setProposal(answer as Proposal);
      }
    } catch (err) {
      setError(errorText(err, "Åtgärden kunde inte utföras."));
    } finally {
      setWorking(false);
    }
  }

  const outcome = proposalOutcome(proposal);
  return (
    <div className={`proposal-card ${proposal.status}`} aria-label={`Förslag: ${proposal.title}`}>
      <strong>{proposal.title}</strong>
      <p className="muted">{proposal.summary}</p>
      <dl className="proposal-preview">
        {proposal.preview.map((row, index) => (
          <div key={`${row.label}-${index}`}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {outcome ? (
        <p className={`notice ${proposal.status === "executed" ? "success" : ""}`} role="status">
          {message || outcome}{" "}
          {proposal.result?.route && <Link to={proposal.result.route}>Öppna {proposal.result.label}</Link>}
        </p>
      ) : (
        <div className="proposal-actions">
          <button type="button" className="button primary small" onClick={() => void decide("execute")} disabled={working || !canDecide(proposal, online)}>
            <Check size={14} aria-hidden="true" />
            {working ? "Utför..." : "Godkänn och utför"}
          </button>
          <button type="button" className="button secondary small" onClick={() => void decide("cancel")} disabled={working || !canDecide(proposal, online)}>
            <X size={14} aria-hidden="true" />
            Avbryt
          </button>
          {!online && <span className="assistant-offline-inline">Kräver uppkoppling</span>}
        </div>
      )}
    </div>
  );
}

export default ProposalCard;
