import { useState } from "react";
import { useApiQuery } from "../api/query";
import { formatMoney } from "../shared/jobLogic";
import type { Job, StockPart } from "../shared/jobTypes";
import { can, type UserRole } from "../shared/roles";
import { formatDateTime } from "../shared/utils";
import { amountText, typedNumber } from "./addons";
import { useAction, useAddon, type Action } from "./requests";
import { Card, ChoosePart, Empty, Field, Page } from "./ui";

type PartRow = {
  part_id: string; article_number: string; part_name: string; unit: string; quantity: string; stock: string; home_code: string | null;
  places: { location_name: string; quantity: string }[]; unit_price: string | null;
  price_change: { created_at: string; before: string | null; after: string | null; price_file: string | null } | null;
};
type Kit = {
  id: string; family: string; version: number; status: string; name: string; model: string; serial_from: string | null; serial_to: string | null;
  interval_hours: number | null; source: string | null; created_by: string | null; created_at: string; fits: boolean | null; lines: (PartRow & { substitutes: PartRow[] })[];
};

const STATUS: Record<string, string> = { draft: "Utkast", active: "I bruk", retired: "Ersatt" };

function about(kit: Kit): string {
  const serial = kit.serial_from || kit.serial_to ? `serienummer ${kit.serial_from ?? "första"} till ${kit.serial_to ?? "och framåt"}` : "alla serienummer";
  return [kit.model, serial, kit.interval_hours && `var ${kit.interval_hours}:e timme`, kit.source && `källa: ${kit.source}`].filter(Boolean).join(", ");
}

function LineText({ line }: { line: PartRow }) {
  return (
    <>
      {amountText(line.quantity, line.unit)} {line.part_name} <span className="addon-muted">{line.article_number}</span>
      <div className="addon-muted">
        {line.home_code ? `Hylla ${line.home_code}` : "Ingen fast hylla"}. {line.places.length ? line.places.map((each) => `${each.location_name}: ${amountText(each.quantity, line.unit)}`).join(", ") : "Inte i lager"}
        {line.unit_price && `. ${formatMoney(line.unit_price)}`}
        {line.price_change?.after && `. Priset ändrades ${formatDateTime(line.price_change.created_at)} från ${formatMoney(line.price_change.before)} till ${formatMoney(line.price_change.after)}`}
      </div>
    </>
  );
}

type Draft = { name: string; model: string; serial_from: string; serial_to: string; interval: string; source: string; lines: { partId: string; quantity: string; substituteFor: string }[] };
const EMPTY: Draft = { name: "", model: "", serial_from: "", serial_to: "", interval: "", source: "", lines: [] };

function KitForm({ from, parts, action, onDone }: { from: Kit | null; parts: StockPart[]; action: Action; onDone: () => void }) {
  const [draft, setDraft] = useState<Draft>(() =>
    from
      ? {
          name: from.name, model: from.model, serial_from: from.serial_from ?? "", serial_to: from.serial_to ?? "", interval: from.interval_hours ? String(from.interval_hours) : "", source: from.source ?? "",
          lines: from.lines.flatMap((line) => [
            { partId: line.part_id, quantity: line.quantity.replace(".", ","), substituteFor: "" },
            ...line.substitutes.map((each) => ({ partId: each.part_id, quantity: each.quantity.replace(".", ","), substituteFor: line.part_id })),
          ]),
        }
      : EMPTY,
  );
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const line = (partId: string, change: Partial<Draft["lines"][number]>) => set({ lines: draft.lines.map((each) => (each.partId === partId ? { ...each, ...change } : each)) });
  const name = (id: string) => parts.find((each) => each.id === id)?.name ?? "";
  const own = draft.lines.filter((each) => !each.substituteFor);
  const ready = draft.name.trim() && draft.model.trim() && own.length > 0 && draft.lines.every((each) => typedNumber(each.quantity)) && (draft.interval === "" || /^\d{1,7}$/.test(draft.interval));
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .send("POST", from ? `/kits/${from.id}/versions` : "/kits", {
            name: draft.name, model: draft.model, serial_from: draft.serial_from.trim() || null, serial_to: draft.serial_to.trim() || null,
            interval_hours: draft.interval ? Number(draft.interval) : null, source: draft.source.trim() || null,
            lines: draft.lines.map((each) => ({ part_id: each.partId, quantity: typedNumber(each.quantity), substitute_for: each.substituteFor || null })),
          }, "Sparat som utkast. Ta det i bruk när innehållet är kontrollerat.")
          .then((saved) => saved && onDone());
      }}
    >
      <div className="addon-fields">
        <Field label="Namn"><input value={draft.name} onChange={(event) => set({ name: event.target.value })} maxLength={150} /></Field>
        <Field label="Maskinmodell"><input value={draft.model} onChange={(event) => set({ model: event.target.value })} maxLength={255} /></Field>
        <Field label="Serienummer från"><input value={draft.serial_from} onChange={(event) => set({ serial_from: event.target.value })} maxLength={100} /></Field>
        <Field label="Serienummer till"><input value={draft.serial_to} onChange={(event) => set({ serial_to: event.target.value })} maxLength={100} /></Field>
        <Field label="Intervall (timmar)"><input inputMode="numeric" value={draft.interval} onChange={(event) => set({ interval: event.target.value })} /></Field>
        <Field label="Källa, t.ex. reservdelslista"><input value={draft.source} onChange={(event) => set({ source: event.target.value })} maxLength={300} /></Field>
      </div>
      {draft.lines.map((each) => (
        <div key={each.partId} className="addon-fields">
          <Field label={name(each.partId)}><input inputMode="decimal" value={each.quantity} onChange={(event) => line(each.partId, { quantity: event.target.value })} /></Field>
          <Field label="Roll">
            <select value={each.substituteFor} onChange={(event) => line(each.partId, { substituteFor: event.target.value })}>
              <option value="">Ingår i paketet</option>
              {own.filter((one) => one.partId !== each.partId).map((one) => <option key={one.partId} value={one.partId}>Godkänd ersättare för {name(one.partId)}</option>)}
            </select>
          </Field>
          <button type="button" className="button ghost small" onClick={() => set({ lines: draft.lines.filter((one) => one.partId !== each.partId && one.substituteFor !== each.partId) })}>Ta bort</button>
        </div>
      ))}
      <ChoosePart parts={parts} label="Lägg till artikel" onPick={(part) => part && !draft.lines.some((each) => each.partId === part.id) && set({ lines: [...draft.lines, { partId: part.id, quantity: "1", substituteFor: "" }] })} />
      <div className="addon-actions">
        <button type="submit" className="button primary" disabled={action.busy || !ready}>{from ? "Spara ny version" : "Spara paket"}</button>
        <button type="button" className="button ghost" onClick={onDone}>Avbryt</button>
      </div>
    </form>
  );
}

export function KitList({ role }: { role: UserRole }) {
  const { data, waiting } = useAddon<Kit[]>("/kits");
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  const action = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  const editor = can(role, "manage_parts");
  return (
    <Page title="Servicepaket" lead="Ett paket ändras aldrig i efterhand. En ändring blir en ny version, och ordrar behåller den version de planerades med.">
      {action.result}
      {editor && (editing === "new" ? <Card title="Nytt paket"><KitForm from={null} parts={parts} action={action} onDone={() => setEditing(null)} /></Card> : <div><button type="button" className="button primary" onClick={() => setEditing("new")}>Nytt paket</button></div>)}
      {!data ? waiting : data.length === 0 ? <Empty>Inga servicepaket än.</Empty> : data.map((kit) => (
        <Card key={kit.id} title={`${kit.name}, version ${kit.version}`} lead={about(kit)}>
          <p><span className={`addon-tag${kit.status === "draft" ? " warn" : ""}`}>{STATUS[kit.status]}</span> <span className="addon-muted">{kit.created_by}, {formatDateTime(kit.created_at)}</span></p>
          <details open={kit.status !== "retired"}>
            <summary>Innehåll ({kit.lines.length})</summary>
            <ul className="addon-rows">{kit.lines.map((line) => <li key={line.part_id}><LineText line={line} />{line.substitutes.map((each) => <div key={each.part_id}>Godkänd ersättare: <LineText line={each} /></div>)}</li>)}</ul>
          </details>
          {editor && editing === kit.id && <KitForm from={kit} parts={parts} action={action} onDone={() => setEditing(null)} />}
          {editor && editing !== kit.id && (
            <div className="addon-actions">
              {kit.status === "draft" && <button type="button" className="button primary small" disabled={action.busy} onClick={() => void action.send("POST", `/kits/${kit.id}/status/approve`, undefined, "Paketet är i bruk.")}>Ta i bruk</button>}
              <button type="button" className="button secondary small" onClick={() => setEditing(kit.id)}>Ny version</button>
              {kit.status === "active" && <button type="button" className="button ghost small" disabled={action.busy} onClick={() => void action.send("POST", `/kits/${kit.id}/status/retire`, undefined, "Paketet används inte längre.")}>Sluta använda</button>}
            </div>
          )}
        </Card>
      ))}
    </Page>
  );
}

type Planned = { id: string; kit_id: string; name: string; version: number; created_by: string | null; created_at: string; contents: { part_id: string; article_number: string; part_name: string; unit: string; quantity: string; unit_price: string | null; instead_of: string | null }[] };

function FittingKit({ kit, job, planned, editor, action }: { kit: Kit; job: Job; planned: boolean; editor: boolean; action: Action }) {
  const [instead, setInstead] = useState<Record<string, string>>({});
  return (
    <li>
      <div className="addon-head"><strong>{kit.name}, version {kit.version}</strong><span className={`addon-tag${kit.fits ? "" : " warn"}`}>{kit.fits ? "Passar maskinen" : kit.fits === false ? "Annat serienummer" : "Serienummer behövs"}</span></div>
      <div className="addon-muted">{about(kit)}</div>
      {kit.fits !== false && (
        <ul className="addon-rows">
          {kit.lines.map((line) => (
            <li key={line.part_id}>
              <LineText line={line} />
              {line.substitutes.length > 0 && (
                <Field label="Ta i stället">
                  <select value={instead[line.part_id] ?? ""} onChange={(event) => setInstead({ ...instead, [line.part_id]: event.target.value })}>
                    <option value="">{line.part_name}</option>
                    {line.substitutes.map((each) => <option key={each.part_id} value={each.part_id}>{each.part_name}, i lager {amountText(each.stock, each.unit)}</option>)}
                  </select>
                </Field>
              )}
            </li>
          ))}
        </ul>
      )}
      {planned ? <p className="job-note ok">Planerat på ordern.</p> : editor && kit.fits && (
        <button type="button" className="button primary" disabled={action.busy} onClick={() => void action.send("POST", `/kits/${kit.id}/plan`, { work_order_id: job.id, substitutes: Object.fromEntries(Object.entries(instead).filter(([, part]) => part)) }, "Hela paketet är planerat på ordern. Registrera det som verkligen används.")}>Planera hela paketet</button>
      )}
    </li>
  );
}

export function OrderKits({ job, role }: { job: Job; role: UserRole }) {
  const planned = useAddon<{ kits: Planned[] }>(`/work-orders/${job.id}/kits`);
  const fitting = useAddon<{ model: string; serial_number: string | null; meter_hours: number | null; kits: Kit[] }>(job.machine_id ? `/machines/${job.machine_id}/kits` : null);
  const action = useAction();
  const editor = (can(role, "work_on_jobs") || can(role, "manage_work_orders")) && ["open", "in_progress", "paused"].includes(job.status);
  return (
    <>
      {action.result}
      <Card title="Planerade paket" lead="Det planerade är inget uttag. Det som används registreras för sig.">
        {!planned.data ? planned.waiting : planned.data.kits.length === 0 ? <Empty>Inget paket är planerat.</Empty> : planned.data.kits.map((kit) => (
          <div key={kit.id}>
            <h3>{kit.name}, version {kit.version}</h3>
            <p className="addon-muted">{kit.created_by}, {formatDateTime(kit.created_at)}</p>
            <ul>{kit.contents.map((each) => <li key={each.part_id}>{amountText(each.quantity, each.unit)} {each.part_name} <span className="addon-muted">{each.article_number}{each.instead_of ? `, i stället för ${each.instead_of}` : ""}{each.unit_price ? `, ${formatMoney(each.unit_price)} när det planerades` : ""}</span></li>)}</ul>
          </div>
        ))}
      </Card>
      <Card title="Paket för maskinen">
        {!job.machine_id ? <Empty>Ordern har ingen maskin.</Empty> : !fitting.data ? fitting.waiting : (
          <>
            <p>{fitting.data.model}. Serienummer: {fitting.data.serial_number ?? "saknas. Skriv in det under Maskinens historik för paket som gäller vissa serienummer"}.</p>
            {fitting.data.kits.length === 0 ? <Empty>Inget paket i bruk för modellen.</Empty> : (
              <ul className="addon-rows">{fitting.data.kits.map((kit) => <FittingKit key={kit.id} kit={kit} job={job} editor={editor} action={action} planned={planned.data?.kits.some((each) => each.kit_id === kit.id) ?? false} />)}</ul>
            )}
          </>
        )}
      </Card>
    </>
  );
}
