import { useEffect, useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { useLocation } from "react-router";
import { useApiClient, useApiQuery } from "../api/query";
import { ConnectionError } from "../api/errors";
import { roleLabel, type UserRole } from "../shared/roles";
import { formatDateTime } from "../shared/utils";
import {
  FEEDBACK_KINDS,
  KIND_SHORT,
  MAX_MESSAGE,
  STATUS_LABELS,
  canSend,
  describeBrowser,
  feedbackFields,
  type FeedbackContext,
  type FeedbackKind,
  type OwnFeedback,
} from "./feedback";
import { APP_VERSION } from "./version";

type Props = {
  role: UserRole;
  onClose: () => void;
};

// The picture chosen, shown from the file itself.
function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    const frame = requestAnimationFrame(() => setUrl(objectUrl));
    return () => {
      cancelAnimationFrame(frame);
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);
  return url ? <img src={url} alt="Vald bild" className="feedback-preview" /> : null;
}

// "Rapportera ett problem": anyone tells the developer what does not work, what
// they wish for or what they wonder. The page, role, version and browser
// go along by themselves.
function FeedbackDialog({ role, onClose }: Props) {
  const { request } = useApiClient();
  const { pathname } = useLocation();
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [message, setMessage] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const mine = useApiQuery<OwnFeedback[]>("/feedback/mine");
  const textRef = useRef<HTMLTextAreaElement>(null);

  const context: FeedbackContext = {
    page: pathname,
    role,
    appVersion: APP_VERSION,
    userAgent: navigator.userAgent,
    screen: `${window.innerWidth}x${window.innerHeight}`,
  };
  const draft = { kind, message, image };

  useEffect(() => {
    textRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function send() {
    if (!canSend(draft) || busy) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      for (const [name, value] of feedbackFields(draft, context)) form.append(name, value);
      if (image) form.append("file", image, image.name);
      await request("/feedback", { method: "POST", body: form });
      setSent(true);
      setMessage("");
      setImage(null);
      mine.reload();
    } catch (err) {
      // The text stays, so nothing has to be written again.
      setError(
        err instanceof ConnectionError
          ? "Ingen anslutning just nu. Texten finns kvar – försök igen när du har nät."
          : err instanceof Error
            ? err.message
            : "Det gick inte att skicka.",
      );
    } finally {
      setBusy(false);
    }
  }

  const earlier = mine.data ?? [];

  return (
    <div className="help-backdrop" onClick={onClose}>
      <div
        className="help-panel feedback-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="help-head">
          <h2 id="feedback-title">Rapportera ett problem</h2>
          <button type="button" className="icon-button" aria-label="Stäng" onClick={onClose}>
            <X size={22} aria-hidden="true" />
          </button>
        </div>

        {sent ? (
          <div className="notice success" role="status">
            Tack! Utvecklaren har fått det. Du ser här när det är åtgärdat.
          </div>
        ) : (
          <p className="muted feedback-intro">Berätta vad som hände eller vad du önskar. Utvecklaren läser allt.</p>
        )}

        <div className="segmented" role="radiogroup" aria-label="Vad gäller det?">
          {FEEDBACK_KINDS.map((option) => (
            <label key={option} className={kind === option ? "selected" : ""}>
              <input type="radio" name="feedback-kind" value={option} checked={kind === option} onChange={() => setKind(option)} />
              {KIND_SHORT[option]}
            </label>
          ))}
        </div>

        <label className="field">
          <span>{kind === "problem" ? "Vad hände? Vad försökte du göra?" : kind === "idea" ? "Vad skulle göra det bättre?" : "Vad undrar du?"}</span>
          <textarea
            ref={textRef}
            rows={5}
            maxLength={MAX_MESSAGE}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
              setSent(false);
            }}
          />
        </label>

        <div className="feedback-image">
          {image ? (
            <>
              <Preview file={image} />
              <button type="button" className="button ghost small" onClick={() => setImage(null)}>
                Ta bort bilden
              </button>
            </>
          ) : (
            <label className="button secondary small">
              <ImagePlus size={18} aria-hidden="true" /> Bifoga skärmdump eller foto
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) setImage(file);
                }}
              />
            </label>
          )}
        </div>

        <p className="feedback-context muted">
          Skickas med: sidan {context.page}, roll {roleLabel(role)}, version {context.appVersion},{" "}
          {describeBrowser(context.userAgent)}.
        </p>

        {error && <div className="notice error">{error}</div>}

        <button type="button" className="button primary" disabled={!canSend(draft) || busy} onClick={() => void send()}>
          {busy ? "Skickar..." : "Skicka"}
        </button>

        {earlier.length > 0 && (
          <details className="fold feedback-mine">
            <summary>Det du skickat ({earlier.length})</summary>
            <ul>
              {earlier.map((item) => (
                <li key={item.id}>
                  <div className="feedback-mine-head">
                    <span className={`status-pill ${item.status === "done" ? "success" : "info"}`}>{STATUS_LABELS[item.status]}</span>
                    <span className="muted">
                      {KIND_SHORT[item.kind]} · {formatDateTime(item.created_at)}
                    </span>
                  </div>
                  <p>{item.message}</p>
                  {item.note && <p className="feedback-note">Svar: {item.note}</p>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

export default FeedbackDialog;
