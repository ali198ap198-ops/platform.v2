import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ChevronRight, FileUp, Plus } from "lucide-react";
import { PATHS, customerPath } from "../app/navigation";
import { customerFields, searchList } from "../shared/search";
import type { ApiRequest } from "../shared/types";
import { EMPTY_CUSTOMER_FORM, customerSummaries, customerSummaryText, townOf } from "./registryLogic";
import { CustomerFields } from "./registryForms";
import { useRegistrySend } from "./useRegistrySend";
import CustomerDetail from "./CustomerDetail";
import type { Customer, Job, Machine } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  // Adds, edits and archives customers and their machines.
  canEdit: boolean;
  // Creates work orders: a machine's "Ny arbetsorder" button.
  canPlan: boolean;
  customers: Customer[];
  machines: Machine[];
  jobs: Job[];
  // The customer opened from the list (/kunder/<id>).
  customerId: string | null;
  onChanged: () => void;
  onNewJob: (machineId: string) => void;
};

// The customer list: one row per customer, tap it to see what they own,
// their jobs and their details.
function CustomersPanel({ apiRequest, canEdit, canPlan, customers, machines, jobs, customerId, onChanged, onNewJob }: Props) {
  const { error, notice, busy, send } = useRegistrySend(apiRequest, onChanged);
  const [adding, setAdding] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");

  const summaries = useMemo(() => customerSummaries(machines, jobs), [machines, jobs]);

  if (customerId) {
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) {
      return (
        <p className="job-note">
          Kunden finns inte. <Link to={PATHS.registry}>Alla kunder</Link>
        </p>
      );
    }
    return (
      <CustomerDetail
        key={customer.id}
        apiRequest={apiRequest}
        canEdit={canEdit}
        canPlan={canPlan}
        customer={customer}
        customers={customers}
        machines={machines.filter((m) => m.customer_id === customer.id)}
        jobs={jobs}
        onChanged={onChanged}
        onNewJob={onNewJob}
      />
    );
  }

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
      <div className="job-row registry-toolbar">
        <input
          className="job-search grow"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Sök namn, kundnummer, telefon, adress eller org.nr"
          aria-label="Sök kund"
        />
        {canEdit && !adding && (
          <button type="button" className="button primary" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden="true" /> Ny kund
          </button>
        )}
        {canEdit && !adding && (
          <Link className="button" to={`${PATHS.setup}?lista=customers`}>
            <FileUp size={16} aria-hidden="true" /> Läs in från fil
          </Link>
        )}
      </div>

      {canEdit && adding && (
        <div className="job-card">
          <CustomerFields
            title="Ny kund"
            initial={EMPTY_CUSTOMER_FORM}
            busy={busy}
            submitLabel="Spara kund"
            onSubmit={(body) =>
              send("/workshop/customers", "POST", body, `${String(body.name)} är tillagd.`).then((ok) => {
                if (ok) setAdding(false);
                return ok;
              })
            }
            onCancel={() => setAdding(false)}
          />
        </div>
      )}

      {archivedCount > 0 && (
        <label className="job-check">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Visa arkiverade ({archivedCount})
        </label>
      )}
      <ul className="job-list customer-list">
        {visible.map((c) => {
          const archived = Boolean(c.archived_at);
          const town = townOf(c.address);
          return (
            <li key={c.id} className={archived ? "archived" : undefined}>
              <Link className="job-list-item" to={customerPath(c.id)}>
                <span className="job-list-main">
                  <strong>
                    {c.name}
                    {c.customer_number && <span className="job-muted"> · Kundnr {c.customer_number}</span>}
                    {archived && <span className="archived-tag">Arkiverad</span>}
                  </strong>
                  <span className="job-muted">{[town, c.phone].filter(Boolean).join(" · ") || "Inga kontaktuppgifter"}</span>
                  <span className="customer-summary">{customerSummaryText(summaries.get(c.id))}</span>
                </span>
                <ChevronRight size={20} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="job-empty">{search.trim() ? `Ingen kund matchar "${search.trim()}".` : "Inga kunder ännu."}</li>
        )}
      </ul>
    </>
  );
}

export default CustomersPanel;
