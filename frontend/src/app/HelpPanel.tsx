import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { UserRole } from "../shared/roles";
import { GLOSSARY, helpFor } from "./help";

type Props = {
  role: UserRole;
  onClose: () => void;
  onFeedback: () => void;
};

// "Så funkar det": the steps of the role's everyday work and the words of
// the trade. Opened from the ? in the top bar or the welcome card.
function HelpPanel({ role, onClose, onFeedback }: Props) {
  const guide = helpFor(role);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="help-backdrop" onClick={onClose}>
      <div
        className="help-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="help-head">
          <h2 id="help-title">{guide.title}</h2>
          <button ref={closeRef} type="button" className="icon-button" aria-label="Stäng hjälpen" onClick={onClose}>
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <ol className="help-steps">
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <h3>Ord som är bra att kunna</h3>
        <dl className="help-glossary">
          {GLOSSARY.map(([term, meaning]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className="button primary" onClick={onClose}>
          Jag förstår
        </button>
        <p className="help-feedback">
          Något som inte funkar, eller en idé?{" "}
          <button type="button" className="link-button" onClick={onFeedback}>
            Rapportera ett problem
          </button>
        </p>
      </div>
    </div>
  );
}

export default HelpPanel;
