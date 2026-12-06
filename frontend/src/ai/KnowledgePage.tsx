import { useState } from "react";
import { FileText, RefreshCw } from "lucide-react";
import { useApiClient, useApiQuery } from "../api/query";
import type { KnowledgeDocument } from "./types";

const STATUS_LABELS: Record<KnowledgeDocument["status"], string> = {
  uploaded: "Uppladdad",
  processing: "Bearbetas",
  processed: "Bearbetad",
  failed: "Misslyckades",
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

// "Dokumentation": the PDFs the AI assistant answers from.
function KnowledgePage() {
  const { request } = useApiClient();
  const documents = useApiQuery<KnowledgeDocument[]>("/knowledge/documents");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  async function upload(file: File) {
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      await request("/knowledge/documents", { method: "POST", body: form });
    } catch (err) {
      setError(errorText(err, "Kunde inte ladda upp dokumentet."));
    } finally {
      setUploading(false);
    }
  }

  async function reindex(documentId: string) {
    setError("");
    try {
      await request(`/knowledge/documents/${encodeURIComponent(documentId)}/reindex`, { method: "POST" });
    } catch (err) {
      setError(errorText(err, "Omindexeringen misslyckades."));
    }
  }

  const loadError = documents.error !== null ? errorText(documents.error, "Kunde inte hämta dokument.") : "";
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <h1>Dokumentation</h1>
          <p>Hantera kundens tekniska dokument och manualer.</p>
        </div>
        <button type="button" className="button ghost" onClick={documents.reload} aria-label="Uppdatera">
          <RefreshCw size={18} aria-hidden="true" />
        </button>
      </div>

      <section className="card upload-card">
        <FileText size={32} aria-hidden="true" />
        <h2>Ladda upp dokument</h2>
        <p>Välj en PDF-fil. Maximal filstorlek är 20 MB.</p>
        <label className="button primary file-button">
          {uploading ? "Laddar upp..." : "Välj PDF-fil"}
          <input
            type="file"
            accept=".pdf,application/pdf"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                void upload(file);
                event.target.value = "";
              }
            }}
          />
        </label>
      </section>

      {(error || loadError) && (
        <p className="notice error" role="alert">
          {error || loadError}
        </p>
      )}

      <section className="card">
        <h2>Uppladdade dokument</h2>
        {documents.loading ? (
          <p className="muted">Hämtar dokument...</p>
        ) : (documents.data ?? []).length === 0 ? (
          <p className="muted">Inga dokument har laddats upp ännu.</p>
        ) : (
          <ul className="document-list">
            {(documents.data ?? []).map((document) => (
              <li className="document-item" key={document.id}>
                <div className="document-info">
                  <FileText size={22} aria-hidden="true" />
                  <div>
                    <strong>{document.filename}</strong>
                    <span className="muted">{new Date(document.created_at).toLocaleDateString("sv-SE")}</span>
                  </div>
                </div>
                <div className="document-actions">
                  <span className={`status-pill ${document.status === "failed" ? "danger" : document.status === "processed" ? "success" : "neutral"}`}>
                    {STATUS_LABELS[document.status]}
                  </span>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => void reindex(document.id)}
                    disabled={document.status === "processing" || uploading}
                  >
                    Indexera om
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default KnowledgePage;
