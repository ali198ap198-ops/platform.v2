import { useState } from "react";
import { useApiQuery } from "../api/query";
import { formatMoney } from "../shared/jobLogic";
import type { StockPart } from "../shared/jobTypes";
import { can, type UserRole } from "../shared/roles";
import { formatDateTime } from "../shared/utils";
import { QUOTE_TEXT, amountText, typedNumber } from "./addons";
import { useAction, useAddon, type Action } from "./requests";
import { Card, ChoosePart, Empty, Field } from "./ui";

type Line = { kind: "labor" | "part" | "other"; part_id: string | null; article_number: string | null; replaces_part_id: string | null; replaces: string | null; description: string; quantity: string; unit: string; unit_price: string; amount: string };
type Version = {
  id: string; version: number; status: string; note: string | null; created_by: string | null; created_at: string; sent_at: string | null; decided_at: string | null; decided_name: string | null;
  decided_how: string | null; decided_by: string | null; net_amount: string; vat_amount: string; total_amount: string; compared_with_version: number | null; lines: Line[];
  changes: { kind: string; description: string; unit: string; change: string; old_quantity: string | null; new_quantity: string | null; before: string | null; after: string | null; difference_value: string }[];
};
type Quotes = {
  order_status: string; versions: Version[]; approved_version: number | null; waits_for_customer: boolean;
  comparison: { part_id: string; article_number: string; part_name: string; unit: string; approved: string; planned: string; taken: string; returned: string; used: string; needs_approval: boolean }[];
};

const CHANGE_TEXT: Record<string, string> = { added: "Tillagt", removed: "Borttaget", changed: "Ändrat" };

type Row = { key: string; kind: Line["kind"]; partId: string | null; replaces: string; description: string; quantity: string; price: string };
const rowOf = (line: Line, index: number): Row => ({ key: `${index}-${line.description}`, kind: line.kind, partId: line.part_id, replaces: line.replaces_part_id ?? "", description: line.description, quantity: line.quantity.replace(".", ","), price: line.unit_price.replace(".", ",") });

function QuoteForm({ orderId, from, parts, action, onDone }: { orderId: string; from: Version | null; parts: StockPart[]; action: Action; onDone: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => from?.lines.map(rowOf) ?? []);
  const [note, setNote] = useState(from?.status === "draft" ? (from.note ?? "") : "");
  const change = (key: string, next: Partial<Row>) => setRows(rows.map((row) => (row.key === key ? { ...row, ...next } : row)));
  const add = (row: Omit<Row, "key">) => setRows([...rows, { ...row, key: `${rows.length}-${Date.now()}` }]);
  const priceOf = (row: Row) => (row.price.trim() === "0" ? "0" : typedNumber(row.price, 2));
  const ready = rows.length > 0 && rows.every((row) => typedNumber(row.quantity) && (row.price.trim() === "" ? row.kind !== "other" : priceOf(row)) && (row.kind !== "other" || row.description.trim()));
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .send("PUT", `/work-orders/${orderId}/quotes`, {
            note: note.trim() || null,
            lines: rows.map((row) => ({ kind: row.kind, part_id: row.partId, replaces_part_id: row.replaces || null, description: row.description.trim() || null, quantity: typedNumber(row.quantity), unit_price: row.price.trim() ? priceOf(row) : null })),
          }, "Utkastet är sparat.")
          .then((saved) => saved && onDone());
      }}
    >
      {rows.map((row) => (
        <div key={row.key} className="addon-fields">
          {row.kind === "part" ? <p><strong>{row.description}</strong></p> : <Field label={row.kind === "labor" ? "Arbete" : "Annat"}><input value={row.description} onChange={(event) => change(row.key, { description: event.target.value })} maxLength={300} /></Field>}
          <Field label={row.kind === "labor" ? "Timmar" : "Mängd"}><input inputMode="decimal" value={row.quantity} onChange={(event) => change(row.key, { quantity: event.target.value })} /></Field>
          <Field label="Pris per enhet utan moms"><input inputMode="decimal" value={row.price} onChange={(event) => change(row.key, { price: event.target.value })} placeholder={row.kind === "other" ? "" : "Dagens pris"} /></Field>
          {row.kind === "part" && (
            <Field label="Ersätter">
              <select value={row.replaces} onChange={(event) => change(row.key, { replaces: event.target.value })}>
                <option value="">Ingen annan del</option>
                {[...new Map([...rows.filter((each) => each.partId && each.partId !== row.partId).map((each) => [each.partId, each.description] as const), ...(row.replaces ? [[row.replaces, parts.find((each) => each.id === row.replaces)?.name ?? "Tidigare del"] as const] : [])])].map(([id, name]) => <option key={id} value={id ?? ""}>{name}</option>)}
              </select>
            </Field>
          )}
          <button type="button" className="button ghost small" onClick={() => setRows(rows.filter((each) => each.key !== row.key))}>Ta bort</button>
        </div>
      ))}
      <ChoosePart parts={parts} label="Lägg till artikel" onPick={(part) => part && add({ kind: "part", partId: part.id, replaces: "", description: part.name, quantity: "1", price: (part.unit_price ?? "").replace(".", ",") })} />
      <div className="addon-actions">
        <button type="button" className="button secondary small" onClick={() => add({ kind: "labor", partId: null, replaces: "", description: "Arbete", quantity: "1", price: "" })}>Lägg till arbete</button>
        <button type="button" className="button secondary small" onClick={() => add({ kind: "other", partId: null, replaces: "", description: "", quantity: "1", price: "" })}>Lägg till annat</button>
      </div>
      <Field label="Anteckning (frivilligt)"><input value={note} onChange={(event) => setNote(event.target.value)} /></Field>
      <div className="addon-actions">
        <button type="submit" className="button primary" disabled={action.busy || !ready}>Spara utkast</button>
        <button type="button" className="button ghost" onClick={onDone}>Avbryt</button>
      </div>
    </form>
  );
}

function Decide({ quote, action }: { quote: Version; action: Action }) {
  const [name, setName] = useState("");
  const [how, setHow] = useState("");
  const send = (status: string, message: string) => void action.send("POST", `/quotes/${quote.id}/decision`, { status, name, how }, message);
  const ready = !action.busy && name.trim() && how.trim();
  return (
    <div className="addon-form">
      <div className="addon-fields">
        <Field label="Vem hos kunden svarade?"><input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} /></Field>
        <Field label="Hur? T.ex. mejl eller telefon"><input value={how} onChange={(event) => setHow(event.target.value)} /></Field>
      </div>
      <div className="addon-actions">
        <button type="button" className="button primary" disabled={!ready} onClick={() => send("approved", "Kundens godkännande är sparat.")}>Kunden godkände</button>
        <button type="button" className="button secondary" disabled={!ready} onClick={() => send("rejected", "Kundens nej är sparat.")}>Kunden sa nej</button>
      </div>
    </div>
  );
}

export function OrderQuotes({ orderId, role }: { orderId: string; role: UserRole }) {
  const { data, waiting } = useAddon<Quotes>(`/work-orders/${orderId}/quotes`);
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  const action = useAction();
  const [editing, setEditing] = useState(false);
  if (!data) return waiting;
  const editor = can(role, "invoice") && data.order_status !== "invoiced";
  const latest = data.versions[0] ?? null;
  return (
    <>
      {action.result}
      {data.waits_for_customer && <p className="job-note warn" role="status">Mer har använts än kunden har godkänt. Ordern kan inte markeras som fakturerad förrän en ny version är godkänd, eller stoppet tas bort på ordern.</p>}
      {data.comparison.length > 0 && (
        <Card title="Godkänt jämfört med använt">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Artikel</th><th>Godkänt</th><th>Planerat</th><th>Uttaget</th><th>Åter</th><th>Använt</th><th /></tr></thead>
              <tbody>
                {data.comparison.map((each) => (
                  <tr key={each.part_id}>
                    <td>{each.part_name} <span className="addon-muted">{each.article_number}</span></td>
                    {[each.approved, each.planned, each.taken, each.returned, each.used].map((value, index) => <td key={["g", "p", "u", "r", "a"][index]}>{amountText(value, each.unit)}</td>)}
                    <td>{each.needs_approval && <span className="addon-tag bad">Inte godkänt</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {editor && latest?.status !== "sent" && (editing ? <Card title={latest?.status === "draft" ? `Ändra utkast, version ${latest.version}` : `Version ${(latest?.version ?? 0) + 1}`}><QuoteForm orderId={orderId} from={latest} parts={parts} action={action} onDone={() => setEditing(false)} /></Card> : (
        <div><button type="button" className="button primary" onClick={() => setEditing(true)}>{latest?.status === "draft" ? "Ändra utkastet" : latest ? "Ny version" : "Skapa offert"}</button></div>
      ))}
      {data.versions.length === 0 && <Empty>Ingen offert än.</Empty>}
      {data.versions.map((quote) => (
        <Card key={quote.id} title={`Version ${quote.version}`}>
          <p><span className={`addon-tag${["sent", "draft"].includes(quote.status) ? " warn" : ""}`}>{QUOTE_TEXT[quote.status]}</span> <span className="addon-muted">{quote.created_by}, {formatDateTime(quote.created_at)}</span></p>
          {quote.decided_at && <p>{quote.decided_name}, {quote.decided_how} <span className="addon-muted">Infört av {quote.decided_by}, {formatDateTime(quote.decided_at)}</span></p>}
          {quote.note && <p>{quote.note}</p>}
          <ul className="addon-rows">{quote.lines.map((line, index) => <li key={`${quote.id}-${String(index)}`} className="addon-head"><div>{line.description}{line.replaces && <span className="addon-muted"> ersätter {line.replaces}</span>}<div className="addon-muted">{amountText(line.quantity, line.unit)} à {formatMoney(line.unit_price)}</div></div><span>{formatMoney(line.amount)}</span></li>)}</ul>
          <p>Netto {formatMoney(quote.net_amount)}, moms {formatMoney(quote.vat_amount)}, <strong>totalt {formatMoney(quote.total_amount)}</strong></p>
          {quote.compared_with_version && (
            <>
              <h3>Ändrat sedan version {quote.compared_with_version}</h3>
              {quote.changes.length === 0 ? <p className="addon-muted">Inget är ändrat.</p> : <ul>{quote.changes.map((each) => <li key={`${each.change}-${each.description}`}><strong>{CHANGE_TEXT[each.change]}:</strong> {each.description}, {each.old_quantity && `från ${amountText(each.old_quantity, each.unit)} à ${formatMoney(each.before)}`}{each.old_quantity && each.new_quantity && " "}{each.new_quantity && `till ${amountText(each.new_quantity, each.unit)} à ${formatMoney(each.after)}`} ({formatMoney(each.difference_value)})</li>)}</ul>}
            </>
          )}
          {editor && quote.status === "draft" && !editing && <button type="button" className="button secondary" disabled={action.busy} onClick={() => void action.send("POST", `/quotes/${quote.id}/send`, undefined, "Versionen är låst. Skicka den själv till kunden: inget mejl går härifrån.")}>Lås och markera som skickad</button>}
          {editor && quote.status === "sent" && <Decide quote={quote} action={action} />}
        </Card>
      ))}
    </>
  );
}
