import { useEffect, useState } from "react";
import { MOVEMENT_LABELS } from "../shared/locations";
import { can, type UserRole } from "../shared/roles";
import type { StockMovement } from "../shared/types";
import { formatDateTime } from "../shared/utils";
import { amountText } from "./addons";
import { useAction, useAddon } from "./requests";
import { Card, Empty, Field, Page } from "./ui";

export type Match = {
  part_id: string; article_number: string; part_name: string; unit: string; how: string; how_text: string; matched: string; sure: boolean;
  supplier_name: string | null; supplier_article_number: string | null; stock: string; home_code: string | null; discontinued: boolean; replacement_number: string | null;
  numbers: { number: string; kind: string; note: string | null; created_at: string; retired_at: string | null }[];
};
type Verdict = "one" | "choose" | "none";

export function MatchRow({ match }: { match: Match }) {
  return (
    <>
      <strong>{match.part_name}</strong> <span className="addon-muted">{match.article_number}</span>{" "}
      <span className={`addon-tag${match.sure ? "" : " warn"}`}>{match.how_text}{match.matched !== match.article_number ? `: ${match.matched}` : ""}</span>
      <div className="addon-muted">
        {[match.supplier_name && `${match.supplier_name} ${match.supplier_article_number ?? ""}`.trim(), match.home_code && `Hylla ${match.home_code}`, `I lager ${amountText(match.stock, match.unit)}`, match.discontinued && "Utgången", match.replacement_number && `Ersätts av ${match.replacement_number}`].filter(Boolean).join(", ")}
      </div>
      {match.numbers.length > 1 && (
        <details>
          <summary>Nummer genom tiden</summary>
          <ul>{match.numbers.map((each) => <li key={`${each.number}-${each.created_at}`}>{each.number} <span className="addon-muted">från {formatDateTime(each.created_at)}{each.retired_at ? ` till ${formatDateTime(each.retired_at)}` : ""}{each.note ? `, ${each.note}` : ""}</span></li>)}</ul>
        </details>
      )}
    </>
  );
}

const VERDICT_TEXT: Record<Verdict, string> = { one: "Säker träff", choose: "Välj själv: inget kopplas ihop automatiskt", none: "Finns inte i registret" };

function MatchList() {
  const action = useAction();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<{ number: string; supplier: string | null; verdict: Verdict; matches: Match[] }[]>([]);
  const typed = text.split("\n").map((line) => line.split(/[;\t]/).map((cell) => cell.trim())).filter(([number]) => number);
  return (
    <Card title="Jämför en lista" lead="Klistra in nummer, ett per rad. Leverantören kan stå efter ett semikolon. Inget ändras i registret.">
      <div className="addon-form">
        <Field label="Nummer"><textarea rows={5} value={text} onChange={(event) => setText(event.target.value)} placeholder={"HF-100; Swedol\n00712"} /></Field>
        {action.result}
        <button
          type="button" className="button secondary" disabled={action.busy || typed.length === 0 || typed.length > 500}
          onClick={() => void action.run(async (request) => setRows((await request("/workshop/addons/articles/match", { method: "POST", body: JSON.stringify({ rows: typed.map(([number, supplier]) => ({ number, supplier: supplier || null })) }) })) as typeof rows), "")}
        >
          Jämför
        </button>
      </div>
      <ul className="addon-rows">
        {rows.map((row, index) => (
          // oxlint-disable-next-line react/no-array-index-key
          <li key={`${row.number}-${index}`}>
            <div className="addon-head"><strong>{row.number}{row.supplier ? ` (${row.supplier})` : ""}</strong><span className={`addon-tag${row.verdict === "one" ? "" : " warn"}`}>{VERDICT_TEXT[row.verdict]}</span></div>
            {row.matches.map((match) => <div key={match.part_id}><MatchRow match={match} /></div>)}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function NumberSearch({ role }: { role: UserRole }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 350);
    return () => clearTimeout(timer);
  }, [text]);
  const { data, waiting } = useAddon<{ verdict: Verdict; matches: Match[] }>(query ? `/articles?q=${encodeURIComponent(query)}` : null);
  return (
    <Page title="Artikelnummer" lead="Hittar gamla nummer, leverantörens nummer, hyllor, andra skrivsätt och nummer som tappat sina nollor.">
      <Card>
        <Field label="Sök"><input type="search" value={text} onChange={(event) => setText(event.target.value)} maxLength={100} autoFocus /></Field>
        {query && (!data ? waiting : (
          <>
            <p className={`job-note${data.verdict === "one" ? " ok" : " warn"}`}>{VERDICT_TEXT[data.verdict]}</p>
            <ul className="addon-rows">{data.matches.map((match) => <li key={match.part_id}><MatchRow match={match} /></li>)}</ul>
          </>
        ))}
      </Card>
      {can(role, "manage_parts") && <MatchList />}
    </Page>
  );
}

type Difference = {
  part_id: string; article_number: string; part_name: string; unit: string; times: number; net: string; absolute: string; to_count: boolean;
  events: { id: string; quantity: string; location_name: string; reason: string; note: string | null; user_name: string | null; created_at: string }[];
};

function Movements({ partId, unit }: { partId: string; unit: string }) {
  const { data, waiting } = useAddon<{ id: string; kind: StockMovement["kind"]; quantity: string; balance_after: string; location_name: string; user_name: string | null; created_at: string }[]>(`/differences/${partId}/movements`);
  if (!data) return waiting;
  return <ul>{data.map((each) => <li key={each.id}>{MOVEMENT_LABELS[each.kind] ?? each.kind}: {amountText(each.quantity, unit)}, saldo {amountText(each.balance_after)} <span className="addon-muted">{each.location_name}, {each.user_name}, {formatDateTime(each.created_at)}</span></li>)}</ul>;
}

export function Differences() {
  const { data, waiting } = useAddon<Difference[]>("/differences");
  const action = useAction();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Page title="Återkommande lagerdifferenser" lead="Artiklar vars saldo har rättats minst två gånger på ett år. Saldot ändras först när en ny inventering godkänns.">
      {action.result}
      {!data ? waiting : data.length === 0 ? <Empty>Ingen artikel har rättats mer än en gång.</Empty> : data.map((each) => (
        <Card key={each.part_id} title={each.part_name} lead={each.article_number}>
          <p className="addon-sum">{each.times} rättelser, netto {amountText(each.net, each.unit)}</p>
          <ul className="addon-rows">{each.events.map((one) => <li key={one.id}>{amountText(one.quantity, each.unit)} i {one.location_name}. Orsak: {one.reason}{one.note ? `. ${one.note}` : ""} <span className="addon-muted">{one.user_name}, {formatDateTime(one.created_at)}</span></li>)}</ul>
          <div className="addon-actions">
            {each.to_count ? <span className="addon-tag warn">Väntar på ny räkning</span> : <button type="button" className="button primary small" disabled={action.busy} onClick={() => void action.send("POST", `/differences/${each.part_id}/recount`, undefined, "Artikeln kommer med i nästa inventering av markerade artiklar.")}>Räkna om</button>}
            <button type="button" className="button ghost small" aria-expanded={open === each.part_id} onClick={() => setOpen(open === each.part_id ? null : each.part_id)}>Lagerhändelser</button>
          </div>
          {open === each.part_id && <Movements partId={each.part_id} unit={each.unit} />}
        </Card>
      ))}
    </Page>
  );
}
