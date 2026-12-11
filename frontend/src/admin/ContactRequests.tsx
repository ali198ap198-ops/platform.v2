import { useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import { workshopErrorMessage } from "../shared/messages";
import { formatDateTime } from "../shared/utils";

type ContactRequest = {
  id: string;
  created_at: string;
  kind: "demo" | "register" | "contact";
  company: string | null;
  name: string;
  email: string;
  phone: string | null;
  message: string | null;
  details: Record<string, string | string[] | boolean | number | null>;
  status: "new" | "done";
  handled_at: string | null;
  note: string | null;
};

const KIND_LABELS: Record<ContactRequest["kind"], string> = {
  demo: "Vill boka demo",
  register: "Vill registrera företaget",
  contact: "Fråga",
};

function detailText(value: ContactRequest["details"][string]): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "Ja" : "Nej";
  return value === null ? "–" : String(value);
}

/**
 * The platform administrator's list of what came in from the website
 * (havra.se): demo requests, companies that want to start, questions.
 */
function ContactRequests() {
  const client = useApiClient();
  const [showDone, setShowDone] = useState(false);
  const query = useApiQuery<ContactRequest[]>(showDone ? "/public/requests" : "/public/requests?status=new");
  const [error, setError] = useState("");
  const items = query.data ?? [];

  async function setStatus(item: ContactRequest, status: ContactRequest["status"]) {
    setError("");
    try {
      await client.request(`/public/requests/${item.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara."));
    }
  }

  return (
    <section className="contact-requests">
      <div className="workshop-list-heading">
        <h2>Från webbplatsen</h2>
        <label className="checkbox-label">
          <input type="checkbox" checked={showDone} onChange={(event) => setShowDone(event.target.checked)} />
          Visa hanterade
        </label>
      </div>
      {error && <div className="notice error">{error}</div>}
      {query.loading && <p className="muted">Hämtar...</p>}
      {!query.loading && items.length === 0 && <p className="muted">Inga nya förfrågningar.</p>}
      <ul className="feedback-list">
        {items.map((item) => (
          <li key={item.id} className="feedback-item">
            <div>
              <strong>{KIND_LABELS[item.kind]}</strong> · {formatDateTime(item.created_at)}
              {item.status === "done" && " · hanterad"}
            </div>
            <div>
              {item.name}
              {item.company ? `, ${item.company}` : ""} · <a href={`mailto:${item.email}`}>{item.email}</a>
              {item.phone ? ` · ${item.phone}` : ""}
            </div>
            {item.message && <p>{item.message}</p>}
            {Object.keys(item.details).length > 0 && (
              <p className="muted">
                {Object.entries(item.details)
                  .map(([key, value]) => `${key}: ${detailText(value)}`)
                  .join(" · ")}
              </p>
            )}
            <button
              type="button"
              className="button secondary"
              onClick={() => void setStatus(item, item.status === "new" ? "done" : "new")}
            >
              {item.status === "new" ? "Markera som hanterad" : "Markera som ny"}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default ContactRequests;
