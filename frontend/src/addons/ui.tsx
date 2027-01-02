import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { findParts } from "../shared/jobLogic";
import type { StockPart } from "../shared/jobTypes";

export function Page({ title, lead, children, wide }: { title: string; lead?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`job-page wide addon-page${wide ? " addon-wide" : ""}`}>
      <div className="page-heading">
        <div>
          <h1>{title}</h1>
          {lead && <p className="addon-muted">{lead}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

export function Card({ title, children, lead }: { title?: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="job-card">
      {title && <h2>{title}</h2>}
      {lead && <p className="addon-muted">{lead}</p>}
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="job-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="job-empty">{children}</p>;
}

/** A button that asks for a reason before it does anything. */
export function WithReason({ label, ask, busy, onSave }: { label: string; ask: string; busy: boolean; onSave: (reason: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open)
    return (
      <button type="button" className="button secondary small" disabled={busy} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(reason.trim()).then((saved) => {
          if (saved !== false) setOpen(false);
        });
      }}
    >
      <Field label={ask}>
        <input value={reason} onChange={(event) => setReason(event.target.value)} autoFocus maxLength={2000} />
      </Field>
      <div className="addon-actions">
        <button type="submit" className="button primary small" disabled={busy || !reason.trim()}>{label}</button>
        <button type="button" className="button ghost small" onClick={() => setOpen(false)}>Avbryt</button>
      </div>
    </form>
  );
}

/** Type a name or number, press the right article. */
export function ChoosePart({ parts, label, onPick, chosen }: { parts: StockPart[]; label: string; chosen?: StockPart | null; onPick: (part: StockPart | null) => void }) {
  const [query, setQuery] = useState("");
  if (chosen)
    return (
      <p>
        <strong>{chosen.name}</strong> <span className="addon-muted">{chosen.article_number}</span>{" "}
        <button type="button" className="button ghost small" onClick={() => onPick(null)}>Byt</button>
      </p>
    );
  const hits = findParts(parts, query);
  return (
    <div>
      <Field label={label}>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Artikelnummer eller namn" autoComplete="off" />
      </Field>
      {query.trim() && hits.length === 0 && <p className="job-note">Ingen artikel hittades.</p>}
      <div className="addon-actions">
        {hits.map((part) => (
          <button
            key={part.id}
            type="button"
            className="button secondary small"
            onClick={() => {
              setQuery("");
              onPick(part);
            }}
          >
            {part.name} ({part.article_number})
          </button>
        ))}
      </div>
    </div>
  );
}

export function OrderLink({ to, number }: { to: string; number: string }) {
  return <Link to={to}>Order {number}</Link>;
}
