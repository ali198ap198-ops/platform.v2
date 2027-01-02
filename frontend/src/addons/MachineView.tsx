import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useApiQuery } from "../api/query";
import { formatMoney } from "../shared/jobLogic";
import type { Customer, Machine } from "../shared/jobTypes";
import MachinePicker from "../shared/MachinePicker";
import { can, type UserRole } from "../shared/roles";
import { formatDateTime } from "../shared/utils";
import { CLAIM_TEXT, EVENT_KINDS, PAYER_TEXT, SCOPE_TEXT, orderAddonPath, typedNumber } from "./addons";
import { useAction, useAddon, type Action } from "./requests";
import { Card, Empty, Field, OrderLink, Page } from "./ui";

type Timeline = {
  machine: { id: string; machine_number: string; model: string; year: number | null; registration_number: string | null; serial_number: string | null; meter_hours: number | null };
  events: { kind: string; at: string; work_order_id: string; order_number: string; title: string; detail: string | null; ref_id: string; user_name: string | null; amount: string | null }[];
};

function Facts({ machine }: { machine: Timeline["machine"] }) {
  const action = useAction();
  const [serial, setSerial] = useState(machine.serial_number ?? "");
  const [hours, setHours] = useState(machine.meter_hours === null ? "" : String(machine.meter_hours));
  const valid = hours.trim() === "" || /^\d{1,8}$/.test(hours.trim());
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action.send("PUT", `/machines/${machine.id}/facts`, { serial_number: serial.trim() || null, meter_hours: hours.trim() ? Number(hours) : null }, "Sparat.");
      }}
    >
      <div className="addon-fields">
        <Field label="Serienummer"><input value={serial} onChange={(event) => setSerial(event.target.value)} maxLength={100} /></Field>
        <Field label="Mätarställning (timmar)"><input inputMode="numeric" value={hours} onChange={(event) => setHours(event.target.value)} /></Field>
      </div>
      {action.result}
      <button type="submit" className="button secondary small" disabled={action.busy || !valid}>Spara uppgifterna</button>
    </form>
  );
}

/** The filters are in the address, so going to an order and back keeps them. */
export function MachineTimeline({ machineId, role, onChoose }: { machineId: string | null; role: UserRole; onChoose: (id: string) => void }) {
  const machines = useApiQuery<Machine[]>("/workshop/machines").data ?? [];
  const customers = useApiQuery<Customer[]>("/workshop/customers").data;
  const customerById = useMemo(() => new Map((customers ?? []).map((each) => [each.id, each])), [customers]);
  const { data, waiting } = useAddon<Timeline>(machineId ? `/machines/${machineId}/timeline` : null);
  const [params, setParams] = useSearchParams();
  const chosen = params.getAll("visa");
  const events = data?.events.filter((each) => chosen.length === 0 || chosen.includes(each.kind)) ?? [];
  const kinds = EVENT_KINDS.filter((each) => data?.events.some((one) => one.kind === each.kind));
  return (
    <Page title="Maskinens historik">
      <Card><MachinePicker machines={machines} customerById={customerById} value={machineId ?? ""} onChange={(id) => id && onChoose(id)} /></Card>
      {machineId && !data && waiting}
      {data && (
        <>
          <Card title={`${data.machine.machine_number} ${data.machine.model}`} lead={[data.machine.registration_number, data.machine.year].filter(Boolean).join(", ")}>
            {can(role, "manage_registry") ? <Facts key={data.machine.id} machine={data.machine} /> : (
              <p>Serienummer: {data.machine.serial_number ?? "saknas"}. Mätarställning: {data.machine.meter_hours ?? "saknas"}.</p>
            )}
          </Card>
          <Card title="Tidslinje">
            <div className="addon-tabs" role="group" aria-label="Visa">
              {kinds.map((each) => (
                <button
                  key={each.kind} type="button" aria-pressed={chosen.includes(each.kind)}
                  onClick={() => setParams(new URLSearchParams((chosen.includes(each.kind) ? chosen.filter((one) => one !== each.kind) : [...chosen, each.kind]).map((kind) => ["visa", kind])), { replace: true })}
                >
                  {each.label}
                </button>
              ))}
            </div>
            {events.length === 0 ? <Empty>Inget har hänt än.</Empty> : (
              <ul className="addon-rows">
                {events.map((each) => (
                  <li key={`${each.kind}-${each.ref_id}-${each.at}-${each.title}`}>
                    <div className="addon-head"><strong>{each.title}</strong>{each.amount && <span>{formatMoney(each.amount)}</span>}</div>
                    {each.detail && <div>{each.detail}</div>}
                    <div className="addon-muted">{formatDateTime(each.at)}{each.user_name ? `, ${each.user_name}` : ""}, <OrderLink to={`${orderAddonPath(each.work_order_id)}?fran=${machineId}`} number={each.order_number} /></div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}

// -------------------------
// Who pays, and warranty
// -------------------------

type Claim = {
  id: string; work_order_id: string; order_number: string; supplier: string; reference: string | null; grounds: string; status: string; requested_amount: string;
  approved_amount: string | null; paid_amount: string; outstanding_amount: string; approved_left_amount: string | null;
  events: { kind: string; title: string; amount: string | null; comment: string | null; user_name: string | null; created_at: string }[];
};
type Share = { scope: string; payer: string; share: string; rule: string };
type Payers = { net_amount: string; scopes: { scope: string; title: string; amount: string; payers: { payer: string; share: string; rule: string; amount: string }[] }[]; totals: { payer: string; amount: string }[]; shares: Share[]; claims: Claim[] };

function ClaimCard({ claim, editor, action }: { claim: Claim; editor: boolean; action: Action }) {
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  const value = amount.trim() === "0" ? "0" : typedNumber(amount, 2);
  const say = (kind: string, message: string, withAmount = false) =>
    void action.send("POST", `/warranty-claims/${claim.id}/events`, { kind, amount: withAmount ? value : null, comment: comment.trim() || null }, message).then((saved) => {
      if (!saved) return;
      setAmount("");
      setComment("");
    });
  return (
    <li>
      <div className="addon-head"><strong>{claim.supplier}{claim.reference ? ` ${claim.reference}` : ""}</strong><span className="addon-tag">{CLAIM_TEXT[claim.status]}</span></div>
      <div><OrderLink to={orderAddonPath(claim.work_order_id, "betalare")} number={claim.order_number} />. {claim.grounds}</div>
      <p>Yrkat {formatMoney(claim.requested_amount)}, godkänt {formatMoney(claim.approved_amount)}, ersatt {formatMoney(claim.paid_amount)}. <strong>Kvar av det yrkade: {formatMoney(claim.outstanding_amount)}</strong>{claim.approved_left_amount !== null && `, kvar att få av det godkända: ${formatMoney(claim.approved_left_amount)}`}</p>
      <details>
        <summary>Händelser</summary>
        <ul>{claim.events.map((each) => <li key={`${each.created_at}-${each.kind}`}>{each.title}{each.amount ? ` ${formatMoney(each.amount)}` : ""}{each.comment ? `: ${each.comment}` : ""} <span className="addon-muted">{each.user_name}, {formatDateTime(each.created_at)}</span></li>)}</ul>
      </details>
      {editor && claim.status !== "closed" && (
        <div className="addon-form">
          {claim.status !== "draft" && (
            <div className="addon-fields">
              <Field label="Belopp (kr)"><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
              <Field label="Kommentar"><input value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
            </div>
          )}
          <div className="addon-actions">
            {claim.status === "draft" && <button type="button" className="button secondary small" disabled={action.busy} onClick={() => say("sent", "Markerat som skickat.")}>Markera som skickat</button>}
            {claim.status !== "draft" && <button type="button" className="button secondary small" disabled={action.busy || value === null} onClick={() => say("decided", "Beslutet är sparat.", true)}>Spara beslut</button>}
            {claim.approved_amount !== null && <button type="button" className="button secondary small" disabled={action.busy || !value || value === "0"} onClick={() => say("paid", "Ersättningen är sparad.", true)}>Spara ersättning</button>}
            <button type="button" className="button ghost small" disabled={action.busy} onClick={() => say("closed", "Ärendet är stängt.")}>Stäng ärendet</button>
          </div>
        </div>
      )}
    </li>
  );
}

export function ClaimList({ role }: { role: UserRole }) {
  const { data, waiting } = useAddon<Claim[]>("/warranty-claims");
  const action = useAction();
  return (
    <Page title="Garantiärenden" lead="Nya ärenden skapas från en order, under Betalare och garanti.">
      {action.result}
      {!data ? waiting : data.length === 0 ? <Empty>Inga garantiärenden.</Empty> : (
        <ul className="addon-rows job-card">{data.map((each) => <ClaimCard key={each.id} claim={each} editor={can(role, "invoice")} action={action} />)}</ul>
      )}
    </Page>
  );
}

export function OrderPayers({ orderId, role }: { orderId: string; role: UserRole }) {
  const { data, waiting } = useAddon<Payers>(`/work-orders/${orderId}/payers`);
  const action = useAction();
  const editor = can(role, "invoice");
  const [scope, setScope] = useState("material");
  const [payer, setPayer] = useState("warranty");
  const [percent, setPercent] = useState("100");
  const [rule, setRule] = useState("");
  const [claim, setClaim] = useState({ supplier: "", reference: "", grounds: "", amount: "" });
  if (!data) return waiting;
  const put = (shares: Share[], message: string) =>
    action.send("PUT", `/work-orders/${orderId}/payers`, { shares: shares.map((each) => ({ scope: each.scope, payer: each.payer, percent: each.share, rule: each.rule })) }, message);
  const requested = typedNumber(claim.amount, 2);
  return (
    <>
      {action.result}
      <Card title="Vem betalar" lead={`Ordern är på ${formatMoney(data.net_amount)} utan moms. Fördelningen ändrar inte underlaget.`}>
        {data.scopes.map((each) => (
          <div key={each.scope}>
            <h3>{each.title}: {formatMoney(each.amount)}</h3>
            <ul>{each.payers.map((row) => <li key={row.payer}>{PAYER_TEXT[row.payer]}: {row.share.replace(".", ",")} %, {formatMoney(row.amount)} <span className="addon-muted">{row.rule}</span></li>)}</ul>
          </div>
        ))}
        <p>{data.totals.map((each) => `${PAYER_TEXT[each.payer]} ${formatMoney(each.amount)}`).join(", ")}</p>
        {editor && data.shares.length > 0 && (
          <div className="addon-actions">
            {data.shares.map((each) => <button key={`${each.scope}-${each.payer}`} type="button" className="button ghost small" disabled={action.busy} onClick={() => void put(data.shares.filter((one) => one !== each), "Fördelningen är ändrad.")}>Ta bort {PAYER_TEXT[each.payer]?.toLowerCase()} på {SCOPE_TEXT[each.scope]?.toLowerCase()}</button>)}
          </div>
        )}
        {editor && (
          <form className="addon-form" onSubmit={(event) => { event.preventDefault(); void put([...data.shares, { scope, payer, share: percent.replace(",", "."), rule }], "Fördelningen är sparad."); }}>
            <div className="addon-fields">
              <Field label="Del av ordern"><select value={scope} onChange={(event) => setScope(event.target.value)}>{Object.entries(SCOPE_TEXT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></Field>
              <Field label="Betalare"><select value={payer} onChange={(event) => setPayer(event.target.value)}>{Object.entries(PAYER_TEXT).filter(([key]) => key !== "customer").map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></Field>
              <Field label="Andel (%)"><input inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} /></Field>
              <Field label="Regel eller skäl"><input value={rule} onChange={(event) => setRule(event.target.value)} maxLength={300} /></Field>
            </div>
            <button type="submit" className="button secondary" disabled={action.busy || !rule.trim() || !typedNumber(percent, 2)}>Lägg till betalare</button>
          </form>
        )}
      </Card>
      <Card title="Garanti">
        {data.claims.length === 0 ? <Empty>Inget garantiärende på ordern.</Empty> : <ul className="addon-rows">{data.claims.map((each) => <ClaimCard key={each.id} claim={each} editor={editor} action={action} />)}</ul>}
        {editor && (
          <form
            className="addon-form"
            onSubmit={(event) => {
              event.preventDefault();
              void action.send("POST", `/work-orders/${orderId}/warranty-claims`, { supplier: claim.supplier, reference: claim.reference.trim() || null, grounds: claim.grounds, requested_amount: requested }, "Garantiärendet är skapat. Inget är skickat.").then((saved) => saved && setClaim({ supplier: "", reference: "", grounds: "", amount: "" }));
            }}
          >
            <div className="addon-fields">
              <Field label="Leverantör"><input value={claim.supplier} onChange={(event) => setClaim({ ...claim, supplier: event.target.value })} maxLength={200} /></Field>
              <Field label="Ärendenummer (frivilligt)"><input value={claim.reference} onChange={(event) => setClaim({ ...claim, reference: event.target.value })} maxLength={100} /></Field>
              <Field label="Grund"><input value={claim.grounds} onChange={(event) => setClaim({ ...claim, grounds: event.target.value })} /></Field>
              <Field label="Yrkat belopp (kr)"><input inputMode="decimal" value={claim.amount} onChange={(event) => setClaim({ ...claim, amount: event.target.value })} /></Field>
            </div>
            <button type="submit" className="button secondary" disabled={action.busy || !claim.supplier.trim() || !claim.grounds.trim() || !requested}>Skapa garantiärende</button>
          </form>
        )}
      </Card>
    </>
  );
}
