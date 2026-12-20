import { useState, type FormEvent } from "react";
import { Mail, Send } from "lucide-react";
import { useApiQuery } from "../api/query";
import { workshopErrorMessage } from "./messages";
import type { ApiRequest } from "./types";
import type { Person } from "./jobTypes";
import { personName } from "./utils";
import {
  emailDocumentText,
  hasRecipient,
  parseRecipients,
  recipientChoices,
  toggleRecipient,
  type EmailDocumentKind,
} from "./emailLogic";

type Option = {
  kind: EmailDocumentKind;
  // Who it usually goes to: the customer's or the technician's address.
  suggested: string;
};

type Props = {
  apiRequest: ApiRequest;
  // /workshop/work-orders/<id>
  jobPath: string;
  orderNumber: string;
  // The documents this user may send, the first chosen to begin with.
  options: Option[];
  // Quick choices under "Till", besides the company's technicians.
  customer: { name: string; email: string } | null;
  me: { id: string; email: string } | null;
};

type EmailStatus = { enabled: boolean; mode: "smtp" | "log" | "off" };

// "Skicka med e-post": a document of the order as a PDF to the customer or
// the technician, with an optional message instead of the standard one.
function EmailDocument({ apiRequest, jobPath, orderNumber, options, customer, me }: Props) {
  const status = useApiQuery<EmailStatus>("/workshop/email-status");
  const [open, setOpen] = useState(false);
  const technicians = useApiQuery<Person[]>(open ? "/workshop/technicians" : null);
  const [kind, setKind] = useState<EmailDocumentKind>(options[0]?.kind ?? "service_report");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Each document suggests its own recipient when it is picked.
  const pick = (next: EmailDocumentKind) => {
    setKind(next);
    setTo(options.find((option) => option.kind === next)?.suggested ?? "");
  };

  if (options.length === 0) return null;
  const enabled = status.data?.enabled ?? true;
  const choices = recipientChoices({
    customerName: customer?.name ?? "",
    customerEmail: customer?.email ?? "",
    people: (technicians.data ?? []).map((person) => ({ ...person, name: personName(person.email) })),
    me,
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseRecipients(to);
    if ("problem" in parsed) {
      setError(parsed.problem);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const sent = (await apiRequest(`${jobPath}/email`, {
        method: "POST",
        body: JSON.stringify({ document: kind, to: parsed.addresses, message: message.trim() || null }),
        // A mail is sent at once or not at all, never queued offline.
        queue: false,
      })) as { sent_to: string[]; mode: string };
      setNotice(
        sent.mode === "log"
          ? `Testläge: e-post är inte kopplad på servern, så mejlet till ${sent.sent_to.join(", ")} skrevs bara i loggen.`
          : `${emailDocumentText(kind)} ${orderNumber} är skickad till ${sent.sent_to.join(", ")}.`,
      );
      setMessage("");
      setOpen(false);
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte skicka mejlet."));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <>
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            pick(options.some((option) => option.kind === kind) ? kind : (options[0]?.kind ?? kind));
            setError("");
            setOpen(true);
          }}
        >
          <Mail size={18} aria-hidden="true" /> Skicka med e-post
        </button>
        {notice && (
          <p className="job-success email-notice" role="status">
            {notice}
          </p>
        )}
      </>
    );
  }

  return (
    <form className="job-card job-form email-form" onSubmit={(event) => void submit(event)}>
      <h2>Skicka med e-post</h2>
      {!enabled && <p className="job-note warn">E-post är inte inställd på servern ännu. Be den som driver servern lägga in SMTP-uppgifterna.</p>}
      {options.length > 1 && (
        <div className="segmented" role="radiogroup" aria-label="Vad ska skickas?">
          {options.map((option) => (
            <label key={option.kind} className={kind === option.kind ? "selected" : undefined}>
              <input
                type="radio"
                name="email-document"
                value={option.kind}
                checked={kind === option.kind}
                onChange={() => pick(option.kind)}
              />
              {emailDocumentText(option.kind)}
            </label>
          ))}
        </div>
      )}
      <label className="job-field">
        <span>Till</span>
        <input
          type="text"
          inputMode="email"
          autoComplete="email"
          value={to}
          onChange={(event) => setTo(event.target.value)}
          placeholder="namn@foretag.se – flera med komma emellan"
        />
      </label>
      {choices.length > 0 && (
        <div className="email-choices" role="group" aria-label="Välj mottagare">
          <span className="muted">Tryck för att lägga till eller ta bort:</span>
          {choices.map((choice) => {
            const chosen = hasRecipient(to, choice.email);
            return (
              <button
                key={choice.email}
                type="button"
                className={chosen ? "email-choice chosen" : "email-choice"}
                aria-pressed={chosen}
                title={choice.email}
                onClick={() => setTo((current) => toggleRecipient(current, choice.email))}
              >
                {choice.label}
              </button>
            );
          })}
        </div>
      )}
      <p className="job-note">Du kan också skriva vilken e-postadress som helst, flera med komma emellan.</p>
      {!options.find((option) => option.kind === kind)?.suggested && (
        <p className="job-note">
          {kind === "job_sheet"
            ? "Ordern har ingen tekniker än. Skriv teknikerns e-post eller tilldela jobbet först."
            : "Kunden har ingen e-post sparad. Skriv den här, eller lägg in den på kunden så föreslås den nästa gång."}
        </p>
      )}
      <label className="job-field">
        <span>Meddelande (valfritt)</span>
        <textarea
          rows={3}
          maxLength={2000}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Tomt: en kort standardhälsning. Företagets namn, telefon och e-post läggs alltid till."
        />
      </label>
      <p className="job-note">
        {emailDocumentText(kind)} {orderNumber} skickas som PDF. Svar på mejlet går till företagets e-post under Företaget.
      </p>
      {error && <p className="job-error">{error}</p>}
      <div className="job-row">
        <button type="submit" className="button primary" disabled={busy || !enabled}>
          <Send size={16} aria-hidden="true" /> {busy ? "Skickar..." : "Skicka"}
        </button>
        <button type="button" className="button ghost" onClick={() => setOpen(false)}>
          Avbryt
        </button>
      </div>
    </form>
  );
}

export default EmailDocument;
