import { useEffect, useState, type FormEvent } from "react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest } from "../shared/types";
import { COMPANY_FIELDS, companyForm, companyPayload, type CompanyDetails, type CompanyForm } from "./companyDetails";

type Props = { apiRequest: ApiRequest; canEdit: boolean };

// The company as seller on service reports and invoice bases. What is left
// empty is printed as "[FYLL I: ...]", so a missing org.nr is never
// guessed and is easy to spot.
function CompanyDetailsPanel({ apiRequest, canEdit }: Props) {
  const [saved, setSaved] = useState<CompanyDetails | null>(null);
  const [form, setForm] = useState<CompanyForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    (apiRequest("/workshop/company-details") as Promise<CompanyDetails>).then(
      (loaded) => {
        if (cancelled) return;
        setSaved(loaded);
        setForm(companyForm(loaded));
      },
      (err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta företagsuppgifterna."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);

  if (!saved || !form) return error ? <p className="job-error">{error}</p> : null;
  const changed = JSON.stringify(form) !== JSON.stringify(companyForm(saved));
  const missing = COMPANY_FIELDS.filter((field) => !form[field.key].trim()).length + (form.f_skatt === "" ? 1 : 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !form) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = (await apiRequest("/workshop/company-details", {
        method: "PUT",
        body: JSON.stringify(companyPayload(form)),
      })) as CompanyDetails;
      setSaved(result);
      setForm(companyForm(result));
      setNotice("Sparat. Uppgifterna står på nästa servicerapport och fakturaunderlag.");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara företagsuppgifterna."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="job-card job-form prices" onSubmit={(event) => void submit(event)}>
      <h2>Företagsuppgifter på underlag</h2>
      <p className="job-note">
        Står längst ned på servicerapporter och fakturaunderlag. Tomma fält skrivs ut som [FYLL I: ...] så att de syns.
      </p>
      {missing > 0 && <p className="job-note warn">{missing} uppgifter saknas och visas som [FYLL I: ...] på kundens PDF.</p>}
      {COMPANY_FIELDS.map((field) => (
        <label key={field.key} className="job-field">
          <span>{field.label}</span>
          <input
            value={form[field.key]}
            placeholder={field.example}
            maxLength={field.max}
            readOnly={!canEdit}
            onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
          />
        </label>
      ))}
      <label className="job-field">
        <span>F-skatt</span>
        <select
          value={form.f_skatt}
          disabled={!canEdit}
          onChange={(event) => setForm({ ...form, f_skatt: event.target.value as CompanyForm["f_skatt"] })}
        >
          <option value="">Inte angivet</option>
          <option value="yes">Godkänd för F-skatt</option>
          <option value="no">Ej godkänd för F-skatt</option>
        </select>
      </label>
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      {canEdit && (
        <button type="submit" className="button primary" disabled={busy || !changed}>
          Spara företagsuppgifter
        </button>
      )}
    </form>
  );
}

export default CompanyDetailsPanel;
