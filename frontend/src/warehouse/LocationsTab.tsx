import { Fragment, useMemo, useState, type FormEvent } from "react";
import type {
  LocationKind,
  Part,
  StockLocation,
  StockLocationCreate,
  StockLocationUpdate,
  WorkshopUser,
  WorkshopUserIdentity,
} from "../shared/types";
import { workshopErrorMessage } from "../shared/messages";
import {
  KIND_LABELS,
  MAX_LOCATION_CODE_LENGTH,
  PARENT_KINDS,
  isActive,
  locationCodeProblem,
  locationLabel,
  parentChoices,
  treeRows,
} from "../shared/locations";
import { formatQuantity } from "../shared/quantities";
import { formatDateTime, personName } from "../shared/utils";
import StockHistory, { type LoadMovements } from "./StockHistory";
import LabelsButton from "./LabelsButton";

export type LocationActions = {
  create: (data: StockLocationCreate) => Promise<void>;
  update: (locationId: string, data: StockLocationUpdate) => Promise<void>;
  makeDefault: (locationId: string) => Promise<void>;
  archive: (locationId: string) => Promise<void>;
  loadMovements: LoadMovements;
};

type Props = {
  locations: StockLocation[];
  parts: Part[];
  partsById: Map<string, Part>;
  // Who can be given a van (GET /workshop/technicians).
  technicians: WorkshopUserIdentity[];
  currentUser: WorkshopUser;
  canManage: boolean;
  actions: LocationActions;
};

type Draft = {
  kind: LocationKind;
  code: string;
  name: string;
  parentId: string;
  technicianId: string;
};

const EMPTY_DRAFT: Draft = { kind: "shelf", code: "", name: "", parentId: "", technicianId: "" };

const KINDS: LocationKind[] = ["warehouse", "zone", "shelf", "bin", "vehicle"];

const PARENT_MISSING: Record<LocationKind, string> = {
  warehouse: "",
  vehicle: "",
  zone: "Välj vilket lager zonen ligger i.",
  shelf: "Välj vilket lager eller vilken zon hyllan står i.",
  bin: "Välj vilken hylla facket sitter på.",
};

function draftFrom(location: StockLocation): Draft {
  return {
    kind: location.kind,
    code: location.code,
    name: location.name,
    parentId: location.parent_id ?? "",
    technicianId: location.technician_id ?? "",
  };
}

function draftProblem(draft: Draft): string {
  const code = locationCodeProblem(draft.code);
  if (code) return code;
  if (!draft.name.trim()) return "Ange ett namn, t.ex. Hylla 14B eller Servicebil 3.";
  if (PARENT_KINDS[draft.kind].length > 0 && !draft.parentId) return PARENT_MISSING[draft.kind];
  if (draft.kind === "vehicle" && !draft.technicianId) return "Välj vilken tekniker som har bilen.";
  return "";
}

// "Platser": the warehouse tree and the vans, what each holds, and its
// history. Parts managers create, change, archive and pick the default.
function LocationsTab({ locations, parts, partsById, technicians, currentUser, canManage, actions }: Props) {
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [openId, setOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const locationsById = useMemo(() => new Map(locations.map((location) => [location.id, location])), [locations]);
  const technicianEmails = useMemo(
    () => new Map(technicians.map((person) => [person.id, personName(person.email)])),
    [technicians],
  );
  // Parts with stock or a flag, per location.
  const contents = useMemo(() => {
    const byLocation = new Map<string, { part: Part; quantity: number; flagged: boolean }[]>();
    for (const part of parts) {
      for (const balance of part.stock_balances) {
        const list = byLocation.get(balance.location_id) ?? [];
        list.push({ part, quantity: balance.quantity, flagged: balance.needs_count });
        byLocation.set(balance.location_id, list);
      }
    }
    return byLocation;
  }, [parts]);

  const rows = treeRows(showArchived ? locations : locations.filter(isActive));
  const archivedCount = locations.filter((location) => !isActive(location)).length;
  const problem = draftProblem(draft);
  const editProblem = draftProblem(editDraft);

  async function run(action: () => Promise<void>, done: string, failed: string): Promise<boolean> {
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await action();
      setSuccess(done);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, failed));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (problem || saving) return;
    const data: StockLocationCreate = { kind: draft.kind, code: draft.code.trim(), name: draft.name.trim() };
    if (PARENT_KINDS[draft.kind].length > 0) data.parent_id = draft.parentId;
    if (draft.kind === "vehicle") data.technician_id = draft.technicianId;
    const saved = await run(
      () => actions.create(data),
      `${KIND_LABELS[draft.kind]} ${data.code.toUpperCase()} är skapad.`,
      "Kunde inte skapa platsen.",
    );
    if (saved) setDraft({ ...EMPTY_DRAFT, kind: draft.kind, parentId: draft.parentId });
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>, location: StockLocation) {
    event.preventDefault();
    if (editProblem || saving) return;
    const update: StockLocationUpdate = {};
    if (editDraft.code.trim().toUpperCase() !== location.code) update.code = editDraft.code.trim();
    if (editDraft.name.trim() !== location.name) update.name = editDraft.name.trim();
    if (PARENT_KINDS[location.kind].length > 0 && editDraft.parentId !== (location.parent_id ?? "")) {
      update.parent_id = editDraft.parentId;
    }
    if (location.kind === "vehicle" && editDraft.technicianId !== (location.technician_id ?? "")) {
      update.technician_id = editDraft.technicianId;
    }
    if (Object.keys(update).length === 0) {
      setEditingId(null);
      return;
    }
    const saved = await run(
      () => actions.update(location.id, update),
      `${locationLabel({ code: update.code?.toUpperCase() ?? location.code, name: update.name ?? location.name })} är sparad.`,
      "Kunde inte spara platsen.",
    );
    if (saved) setEditingId(null);
  }

  function technicianLabel(id: string | null): string {
    if (!id) return "–";
    if (id === currentUser.id) return "Du";
    return technicianEmails.get(id) ?? "Okänd användare";
  }

  function technicianSelect(value: string, onChange: (id: string) => void) {
    return (
      <select className="panel-select" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Välj tekniker</option>
        {technicians.map((person) => (
          <option key={person.id} value={person.id}>
            {person.id === currentUser.id ? `${personName(person.email)} (du)` : personName(person.email)}
          </option>
        ))}
      </select>
    );
  }

  function parentSelect(kind: LocationKind, value: string, onChange: (id: string) => void, selfId?: string) {
    return (
      <select className="panel-select" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Välj plats</option>
        {parentChoices(locations, kind)
          .filter((location) => location.id !== selfId)
          .map((location) => (
            <option key={location.id} value={location.id}>
              {location.path}
            </option>
          ))}
      </select>
    );
  }

  // Columns of the table, for the rows that span it.
  const columns = canManage ? 6 : 5;

  return (
    <>
      {canManage && (
        <form className="panel-card" onSubmit={create}>
          <h2>Ny plats</h2>
          <p className="part-picker-hint">
            Lager delas in i zoner, hyllor och fack. Varje servicebil är en egen plats som hör till en
            tekniker; teknikerns uttag tas från bilen utan att något behöver väljas.
          </p>
          <div className="panel-form-grid">
            <label>
              Typ
              <select
                className="panel-select"
                value={draft.kind}
                onChange={(event) =>
                  setDraft({ ...draft, kind: event.target.value as LocationKind, parentId: "", technicianId: "" })
                }
              >
                {KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Kod
              <input
                className="panel-select"
                value={draft.code}
                maxLength={MAX_LOCATION_CODE_LENGTH}
                placeholder={draft.kind === "vehicle" ? "T.ex. BIL-3" : "T.ex. 14B"}
                autoComplete="off"
                onChange={(event) => setDraft({ ...draft, code: event.target.value })}
              />
            </label>
            <label>
              Namn
              <input
                className="panel-select"
                value={draft.name}
                maxLength={100}
                placeholder={draft.kind === "vehicle" ? "T.ex. Servicebil Patrik" : "T.ex. Hylla 14B"}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            {PARENT_KINDS[draft.kind].length > 0 && (
              <label>
                Ligger i
                {parentSelect(draft.kind, draft.parentId, (parentId) => setDraft({ ...draft, parentId }))}
              </label>
            )}
            {draft.kind === "vehicle" && (
              <label>
                Tekniker
                {technicianSelect(draft.technicianId, (technicianId) => setDraft({ ...draft, technicianId }))}
              </label>
            )}
          </div>
          {(draft.code || draft.name) && problem && (
            <div className="workshop-warning workshop-form-message">{problem}</div>
          )}
          <button className="panel-primary-button" type="submit" disabled={saving || problem !== ""}>
            {saving ? "Sparar..." : "Skapa plats"}
          </button>
        </form>
      )}

      {error && <div className="notice error">{error}</div>}
      {success && <div className="workshop-success">{success}</div>}

      <div className="list-section">
        <div className="workshop-list-heading">
          <h2>Platser</h2>
          <LabelsButton
            kind="locations"
            ids={locations.filter((location) => isActive(location) && location.kind !== "warehouse").map((location) => location.id)}
          >
            Hylletiketter
          </LabelsButton>
          {archivedCount > 0 && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(event) => setShowArchived(event.target.checked)}
              />
              Visa arkiverade ({archivedCount})
            </label>
          )}
        </div>

        <div className="data-table-wrap">
          <table className="data-table location-table">
            <thead>
              <tr>
                <th>Plats</th>
                <th>Typ</th>
                <th>Tekniker</th>
                <th className="num">Artiklar</th>
                <th>Status</th>
                {canManage && <th aria-label="Åtgärder" />}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ location, depth }) => {
                const held = contents.get(location.id) ?? [];
                const flagged = held.filter((item) => item.flagged).length;
                const archived = !isActive(location);
                const open = openId === location.id;
                const editing = editingId === location.id;

                return (
                  <Fragment key={location.id}>
                    <tr className={archived ? "location-archived" : ""}>
                      <td>
                        <button
                          type="button"
                          className="location-name"
                          style={{ paddingLeft: `${depth * 1.25}rem` }}
                          aria-expanded={open}
                          onClick={() => setOpenId(open ? null : location.id)}
                        >
                          <strong>{location.code}</strong> {location.name !== location.code && location.name}
                        </button>
                      </td>
                      <td>{KIND_LABELS[location.kind]}</td>
                      <td>{location.kind === "vehicle" ? technicianLabel(location.technician_id) : "–"}</td>
                      <td className="num">
                        {held.filter((item) => item.quantity !== 0).length}
                        {flagged > 0 && (
                          <span className="part-number-badge warn">{flagged} att räkna</span>
                        )}
                      </td>
                      <td>
                        {archived
                          ? `Arkiverad ${formatDateTime(location.archived_at)}`
                          : location.is_default
                            ? "Standardplats"
                            : "Aktiv"}
                      </td>
                      {canManage && (
                        <td>
                          {!archived && (
                            <div className="row-actions">
                              <button
                                type="button"
                                disabled={saving}
                                aria-expanded={editing}
                                onClick={() => {
                                  setEditingId(editing ? null : location.id);
                                  setEditDraft(draftFrom(location));
                                }}
                              >
                                {editing ? "Stäng" : "Ändra"}
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>

                    {editing && (
                      <tr className="workshop-stale-row">
                        <td colSpan={columns}>
                          <form className="part-card-form" onSubmit={(event) => void saveEdit(event, location)}>
                            <div className="panel-form-grid">
                              <label>
                                Kod
                                <input
                                  className="panel-select"
                                  value={editDraft.code}
                                  maxLength={MAX_LOCATION_CODE_LENGTH}
                                  onChange={(event) => setEditDraft({ ...editDraft, code: event.target.value })}
                                />
                              </label>
                              <label>
                                Namn
                                <input
                                  className="panel-select"
                                  value={editDraft.name}
                                  maxLength={100}
                                  onChange={(event) => setEditDraft({ ...editDraft, name: event.target.value })}
                                />
                              </label>
                              {PARENT_KINDS[location.kind].length > 0 && (
                                <label>
                                  Ligger i
                                  {parentSelect(
                                    location.kind,
                                    editDraft.parentId,
                                    (parentId) => setEditDraft({ ...editDraft, parentId }),
                                    location.id,
                                  )}
                                </label>
                              )}
                              {location.kind === "vehicle" && (
                                <label>
                                  Tekniker
                                  {technicianSelect(editDraft.technicianId, (technicianId) =>
                                    setEditDraft({ ...editDraft, technicianId }),
                                  )}
                                </label>
                              )}
                            </div>
                            {editProblem && (
                              <div className="workshop-warning workshop-form-message">{editProblem}</div>
                            )}
                            <div className="row-actions">
                              <button
                                className="panel-primary-button"
                                type="submit"
                                disabled={saving || editProblem !== ""}
                              >
                                {saving ? "Sparar..." : "Spara"}
                              </button>
                              <button type="button" onClick={() => setEditingId(null)} disabled={saving}>
                                Avbryt
                              </button>
                              {!location.is_default && location.kind !== "vehicle" && (
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() =>
                                    void run(
                                      () => actions.makeDefault(location.id),
                                      `${locationLabel(location)} är nu standardplats.`,
                                      "Kunde inte byta standardplats.",
                                    )
                                  }
                                >
                                  Gör till standardplats
                                </button>
                              )}
                              {!location.is_default && (
                                <button
                                  type="button"
                                  className="row-action-danger"
                                  disabled={saving}
                                  title="Bara en tom plats kan arkiveras. Historiken finns kvar och koden kan användas igen."
                                  onClick={() =>
                                    void run(
                                      () => actions.archive(location.id),
                                      `${locationLabel(location)} är arkiverad.`,
                                      "Kunde inte arkivera platsen.",
                                    ).then((done) => {
                                      if (done) setEditingId(null);
                                    })
                                  }
                                >
                                  Arkivera
                                </button>
                              )}
                            </div>
                            {!location.is_default && (
                              <p className="part-picker-hint">
                                Bara en tom plats kan arkiveras. Historiken finns kvar och koden kan användas igen.
                              </p>
                            )}
                          </form>
                        </td>
                      </tr>
                    )}

                    {open && (
                      <tr className="workshop-stale-row">
                        <td colSpan={columns}>
                          <div className="location-detail">
                            <p className="part-picker-hint">{location.path}</p>
                            <h3>Saldo på platsen</h3>
                            {held.length === 0 ? (
                              <p className="part-picker-hint">Platsen är tom.</p>
                            ) : (
                              <ul className="location-contents">
                                {held.map(({ part, quantity, flagged: isFlagged }) => (
                                  <li key={part.id}>
                                    <strong>{part.article_number}</strong> {part.name}:{" "}
                                    <span className={quantity < 0 ? "workshop-diff negative" : ""}>
                                      {formatQuantity(quantity, part.unit)}
                                    </span>
                                    {isFlagged && <span className="part-number-badge warn">Behöver räknas</span>}
                                  </li>
                                ))}
                              </ul>
                            )}
                            <h3>Historik</h3>
                            <StockHistory
                              filter={{ location_id: location.id }}
                              load={actions.loadMovements}
                              partsById={partsById}
                              locationsById={locationsById}
                              currentUser={currentUser}
                              version={parts}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

export default LocationsTab;
