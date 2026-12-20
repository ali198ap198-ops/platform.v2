import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Archive, ArchiveRestore, FileUp, Pencil, Plus } from "lucide-react";
import { PATHS, customerPath } from "../app/navigation";
import { machineFields, searchList } from "../shared/search";
import type { ApiRequest } from "../shared/types";
import { EMPTY_MACHINE_FORM, machineForm } from "./registryLogic";
import { MachineFields } from "./registryForms";
import { useRegistrySend } from "./useRegistrySend";
import type { Customer, Machine } from "../shared/jobTypes";

type Props = {
  apiRequest: ApiRequest;
  // Adds, edits and archives machine cards.
  canEdit: boolean;
  // Creates work orders: the machine's "Arbetsorder" button.
  canPlan: boolean;
  customers: Customer[];
  machines: Machine[];
  onChanged: () => void;
  onNewJob: (machineId: string) => void;
};

// The machine cards on their own page, found by MK number, model, reg.nr,
// year or owner. "?kund=<id>" shows one customer's machines.
function MachinesPanel({ apiRequest, canEdit, canPlan, customers, machines, onChanged, onNewJob }: Props) {
  const { error, notice, busy, send } = useRegistrySend(apiRequest, onChanged);
  const [params, setParams] = useSearchParams();
  const ownerFilter = params.get("kund") ?? "";
  const [editing, setEditing] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");

  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const filterOwner = ownerFilter ? customerById.get(ownerFilter) : undefined;
  const activeCustomers = customers
    .filter((c) => !c.archived_at)
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const ownerArchived = (m: Machine) => Boolean(customerById.get(m.customer_id)?.archived_at);
  const isArchived = (m: Machine) => Boolean(m.archived_at) || ownerArchived(m);

  const mine = machines.filter((m) => !ownerFilter || m.customer_id === ownerFilter);
  const archivedCount = mine.filter(isArchived).length;
  const sorted = mine
    .filter((m) => showArchived || !isArchived(m))
    .sort((a, b) => a.machine_number.localeCompare(b.machine_number, "sv", { numeric: true }));
  const visible = searchList(sorted, search, (m) => machineFields(m, customerById.get(m.customer_id)));

  const clearOwner = () => {
    params.delete("kund");
    setParams(params, { replace: true });
  };

  return (
    <>
      {error && <p className="job-error">{error}</p>}
      {notice && (
        <p className="job-success" role="status">
          {notice}
        </p>
      )}
      {filterOwner && (
        <p className="registry-filter">
          Maskiner som tillhör <strong>{filterOwner.name}</strong>
          <button type="button" className="button ghost" onClick={clearOwner}>
            Visa alla maskiner
          </button>
        </p>
      )}
      <div className="job-row registry-toolbar">
        <input
          className="job-search grow"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Sök MK-nr, modell, reg.nr, årsmodell eller kund"
          aria-label="Sök maskin"
        />
        {canEdit && (
          <Link className="button" to={`${PATHS.setup}?lista=machines`}>
            <FileUp size={16} aria-hidden="true" /> Läs in från fil
          </Link>
        )}
      </div>
      {archivedCount > 0 && (
        <label className="job-check">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Visa arkiverade ({archivedCount})
        </label>
      )}
      <ul className="registry">
        {visible.map((m) => {
          const owner = customerById.get(m.customer_id);
          const archived = Boolean(m.archived_at);
          const ownerGone = ownerArchived(m);
          if (editing === m.id) {
            return (
              <li key={m.id} className="job-card">
                <MachineFields
                  title={`Ändra ${m.machine_number}`}
                  initial={machineForm(m)}
                  customers={owner && !activeCustomers.includes(owner) ? [owner, ...activeCustomers] : activeCustomers}
                  busy={busy}
                  submitLabel="Spara ändringar"
                  onSubmit={(body) =>
                    send(`/workshop/machines/${m.id}`, "PATCH", body, `${String(body.machine_number)} är sparad.`).then((ok) => {
                      if (ok) setEditing(null);
                      return ok;
                    })
                  }
                  onCancel={() => setEditing(null)}
                />
              </li>
            );
          }
          return (
            <li key={m.id} className={`job-card${archived || ownerGone ? " archived" : ""}`}>
              <div className="job-row spread top">
                <div className="registry-main">
                  <strong>
                    {m.machine_number} · {m.model}
                    {archived && <span className="archived-tag">Arkiverad</span>}
                  </strong>
                  {(m.year || m.registration_number) && (
                    <span className="job-muted">
                      {[m.year && `Årsmodell ${m.year}`, m.registration_number && `Reg.nr ${m.registration_number}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                  <span className="job-muted">
                    Ägare: {owner ? <Link to={customerPath(owner.id)}>{owner.name}</Link> : "Okänd kund"}
                    {ownerGone && " (arkiverad kund)"}
                  </span>
                  {m.notes && <span className="job-muted">{m.notes}</span>}
                </div>
                <span className="job-row">
                  {canPlan && !archived && !ownerGone && (
                    <button type="button" className="button ghost" onClick={() => onNewJob(m.id)}>
                      <Plus size={16} /> Arbetsorder
                    </button>
                  )}
                  {canEdit && !archived && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Ändra ${m.machine_number}`}
                      disabled={busy}
                      onClick={() => setEditing(m.id)}
                    >
                      <Pencil size={16} />
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={archived ? `Återställ ${m.machine_number}` : `Arkivera ${m.machine_number}`}
                      title={archived ? (ownerGone ? "Återställ kunden först" : "Återställ") : "Arkivera"}
                      disabled={busy || (archived && ownerGone)}
                      onClick={() =>
                        void send(
                          `/workshop/machines/${m.id}/${archived ? "restore" : "archive"}`,
                          "POST",
                          undefined,
                          archived
                            ? `${m.machine_number} är återställd.`
                            : `${m.machine_number} är arkiverad. Den får inga nya order; historiken finns kvar.`,
                        )
                      }
                    >
                      {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                    </button>
                  )}
                </span>
              </div>
            </li>
          );
        })}
        {visible.length === 0 && (
          <li className="job-empty">
            {search.trim() ? `Ingen maskin matchar "${search.trim()}".` : filterOwner ? "Kunden har inga maskiner." : "Inga maskiner ännu."}
          </li>
        )}
      </ul>
      {canEdit && activeCustomers.length === 0 && (
        <p className="job-note">
          Lägg först till en kund under <Link to={PATHS.registry}>Kunder</Link>, sedan maskinen. Har ni en lista med
          maskiner och ägare? <Link to={`${PATHS.setup}?lista=machines`}>Läs in den</Link> så läggs kunderna till samtidigt.
        </p>
      )}

      {canEdit && activeCustomers.length > 0 && (
        <div className="job-card">
          <MachineFields
            key={ownerFilter}
            title="Nytt maskinkort"
            initial={{ ...EMPTY_MACHINE_FORM, customer_id: filterOwner && !filterOwner.archived_at ? filterOwner.id : "" }}
            customers={activeCustomers}
            busy={busy}
            submitLabel="Spara maskinkort"
            resetAfterSave
            onSubmit={(body) => send("/workshop/machines", "POST", body, `${String(body.machine_number)} är tillagd.`)}
          />
        </div>
      )}
    </>
  );
}

export default MachinesPanel;
