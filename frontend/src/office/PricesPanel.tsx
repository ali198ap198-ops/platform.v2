import { useEffect, useState, type FormEvent } from "react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest, WorkshopUser } from "../shared/types";
import { buildUserDirectory, byUserLabel, EMPTY_USER_DIRECTORY, type UserDirectory } from "../shared/utils";
import { pricesForm, pricesPayload, type PricesForm } from "./billingLogic";
import CompanyDetailsPanel from "./CompanyDetailsPanel";
import type { Person, Prices } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  // Sets the prices; everyone else sees them.
  canEdit: boolean;
};

const FIELDS: { key: keyof PricesForm; label: string; unit: string; empty: string }[] = [
  { key: "hourly_rate", label: "Timpris", unit: "kr/h", empty: "" },
  { key: "travel_rate", label: "Restid", unit: "kr/h", empty: "Tomt: samma som timpriset på ordern." },
  { key: "callout_fee", label: "Framkörning", unit: "kr per gång", empty: "Tomt: kontoret sätter priset på varje order." },
  { key: "mileage_rate", label: "Milersättning", unit: "kr/km", empty: "Tomt: kontoret sätter priset på varje order." },
  { key: "vat_percent", label: "Moms", unit: "%", empty: "" },
];

// The company's prices: what work, travel and call-outs cost when neither
// the order nor the customer has a price of its own.
function PricesPanel({ apiRequest, currentUser, canEdit }: Props) {
  const [prices, setPrices] = useState<Prices | null>(null);
  const [form, setForm] = useState<PricesForm | null>(null);
  const [directory, setDirectory] = useState<UserDirectory>(EMPTY_USER_DIRECTORY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiRequest("/workshop/prices") as Promise<Prices>,
      (apiRequest("/workshop/users") as Promise<Person[]>).catch(() => [] as Person[]),
    ])
      .then(([loaded, users]) => {
        if (cancelled) return;
        setPrices(loaded);
        setForm(pricesForm(loaded));
        setDirectory(buildUserDirectory(users));
      })
      .catch((err) => {
        if (!cancelled) setError(workshopErrorMessage(err, "Kunde inte hämta priserna."));
      });
    return () => {
      cancelled = true;
    };
  }, [apiRequest]);

  if (!prices || !form) {
    return error ? <p className="job-error">{error}</p> : <p className="job-note">Hämtar priserna...</p>;
  }

  const parsed = pricesPayload(form);
  const problem = "problem" in parsed ? parsed.problem : "";
  const changed = JSON.stringify(form) !== JSON.stringify(pricesForm(prices));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!("body" in parsed) || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = (await apiRequest("/workshop/prices", { method: "PUT", body: JSON.stringify(parsed.body) })) as Prices;
      setPrices(saved);
      setForm(pricesForm(saved));
      setNotice("Priserna är sparade. De gäller order som inte är fakturerade.");
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara priserna."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form className="job-card job-form prices" onSubmit={(event) => void submit(event)}>
      <h2>Priser</h2>
      <p className="job-note">
        Priser exklusive moms. Ett timpris på ordern går före kundens, och kundens går före företagets. Fakturerade
        order behåller priserna de fakturerades med.
      </p>
      {!prices.configured && (
        <p className="job-note warn">Priserna är serverns standardvärden tills de sparas här första gången.</p>
      )}
      {FIELDS.map((field) => (
        <label key={field.key} className="job-field">
          <span>
            {field.label} ({field.unit})
          </span>
          <input
            value={form[field.key]}
            inputMode="decimal"
            readOnly={!canEdit}
            required={field.empty === ""}
            onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
          />
          {field.empty && <small className="job-muted">{field.empty}</small>}
        </label>
      ))}
      {prices.updated_at && (
        <p className="job-note">
          Senast ändrade {prices.updated_at.slice(0, 10)}
          {prices.updated_by ? ` av ${byUserLabel(prices.updated_by, currentUser, directory)}` : ""}.
        </p>
      )}
      {canEdit && problem && <p className="job-note warn">{problem}</p>}
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      {canEdit && (
        <button type="submit" className="button primary" disabled={busy || !changed || problem !== ""}>
          Spara priser
        </button>
      )}
    </form>
    <CompanyDetailsPanel apiRequest={apiRequest} canEdit={canEdit} />
    </>
  );
}

export default PricesPanel;
