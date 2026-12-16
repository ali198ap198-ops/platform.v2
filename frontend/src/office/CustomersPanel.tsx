import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Archive, ArchiveRestore, Pencil } from "lucide-react";
import { PATHS } from "../app/navigation";
import { customerFields, searchList } from "../shared/search";
import type { ApiRequest } from "../shared/types";
import { EMPTY_CUSTOMER_FORM, customerForm, customerTermsText } from "./registryLogic";
import { CustomerFields } from "./registryForms";
import { useRegistrySend } from "./useRegistrySend";
import type { Customer, Machine } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  // Adds, edits and archives customers.
  canEdit: boolean;
  customers: Customer[];
  machines: Machine[];
  onChanged: () => void;
};

// The customers on their own page: contact details, prices and terms. The
// machine cards are on "Maskiner"; each customer links to theirs.
function CustomersPanel({ apiRequest, canEdit, customers, machines, onChanged }: Props) {
  const { error, notice, busy, send } = useRegistrySend(apiRequest, onChanged);
  const [editing, setEditing] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");

  const machineCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of machines) if (!m.archived_at) counts.set(m.customer_id, (counts.get(m.customer_id) ?? 0) + 1);
    return counts;
  }, [machines]);
  const archivedCount = customers.filter((c) => c.archived_at).length;
  const sorted = customers
    .filter((c) => showArchived || !c.archived_at)
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const visible = searchList(sorted, search, customerFields);

  return (
    <>
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      <input
        className="job-search"
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Sök namn, kundnummer, telefon, adress eller org.nr"
        aria-label="Sök kund"
      />
      {archivedCount > 0 && (
        <label className="job-check">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Visa arkiverade ({archivedCount})
        </label>
      )}
      <ul className="registry">
        {visible.map((c) => {
          const archived = Boolean(c.archived_at);
          const terms = customerTermsText(c);
          const count = machineCount.get(c.id) ?? 0;
          return (
            <li key={c.id} className={`job-card${archived ? " archived" : ""}`}>
              {editing === c.id ? (
                <CustomerFields
                  title={`Ändra ${c.name}`}
                  initial={customerForm(c)}
                  busy={busy}
                  submitLabel="Spara ändringar"
                  onSubmit={(body) =>
                    send(`/workshop/customers/${c.id}`, "PATCH", body, `${String(body.name)} är sparad.`).then((ok) => {
                      if (ok) setEditing(null);
                      return ok;
                    })
                  }
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <div className="job-row spread top">
                  <div className="registry-main">
                    <strong>
                      {c.name}
                      {c.customer_number && <span className="job-muted"> · Kundnr {c.customer_number}</span>}
                      {archived && <span className="archived-tag">Arkiverad</span>}
                    </strong>
                    <span className="job-muted">
                      {[c.phone, c.address, c.email, c.org_number && `Org.nr ${c.org_number}`].filter(Boolean).join(" · ") ||
                        "Inga kontaktuppgifter"}
                    </span>
                    {terms && <span className="job-muted">{terms}</span>}
                    {c.terms && <span className="job-muted">Villkor: {c.terms}</span>}
                    <Link className="registry-link" to={`${PATHS.machines}?kund=${encodeURIComponent(c.id)}`}>
                      {count === 0 ? "Inga maskiner" : count === 1 ? "1 maskin" : `${count} maskiner`} →
                    </Link>
                  </div>
                  {canEdit && (
                    <span className="job-row">
                      {!archived && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Ändra ${c.name}`}
                          disabled={busy}
                          onClick={() => setEditing(c.id)}
                        >
                          <Pencil size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={archived ? `Återställ ${c.name}` : `Arkivera ${c.name}`}
                        title={archived ? "Återställ" : "Arkivera"}
                        disabled={busy}
                        onClick={() =>
                          void send(
                            `/workshop/customers/${c.id}/${archived ? "restore" : "archive"}`,
                            "POST",
                            undefined,
                            archived
                              ? `${c.name} är återställd.`
                              : `${c.name} är arkiverad. Kunden får inga nya maskiner eller order; historiken finns kvar.`,
                          )
                        }
                      >
                        {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                      </button>
                    </span>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="job-empty">{search.trim() ? `Ingen kund matchar "${search.trim()}".` : "Inga kunder ännu."}</li>
        )}
      </ul>

      {canEdit && (
        <div className="job-card">
          <CustomerFields
            title="Ny kund"
            initial={EMPTY_CUSTOMER_FORM}
            busy={busy}
            submitLabel="Spara kund"
            resetAfterSave
            onSubmit={(body) => send("/workshop/customers", "POST", body, `${String(body.name)} är tillagd.`)}
          />
        </div>
      )}
    </>
  );
}

export default CustomersPanel;
