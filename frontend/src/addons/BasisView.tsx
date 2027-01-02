import { useState } from "react";
import { Link } from "react-router";
import { useApiQuery } from "../api/query";
import { PATHS } from "../app/navigation";
import { formatMoney } from "../shared/jobLogic";
import type { StockPart } from "../shared/jobTypes";
import { formatDateTime } from "../shared/utils";
import { ANSWERS, DECISION_TEXT, amountText, orderAddonPath, typedNumber } from "./addons";
import { useAction, useAddon, type Action } from "./requests";
import { Card, Empty, Field, OrderLink, Page, WithReason } from "./ui";

type Source = { kind: string; id: string; quantity: string; created_at?: string; user_name?: string; location_name?: string; reference?: string; unit?: string; converted?: string | null };
type Material = {
  part_id: string; article_number: string; part_name: string; unit: string; taken: string; returned: string; used: string; on_basis: string;
  covered: string; missing: string | null; summary: string; calculation: string; sources: Source[]; deviation: { id: string; status: string } | null;
};
type Question = {
  id: string; work_order_id: string; order_number: string; part_name: string | null; unit: string | null; question: string; asked_by: string | null;
  asked_to: string | null; asked_at: string; answer: string | null; quantity: string | null; comment: string | null; answered_by: string | null;
};
type Control = {
  work_order_id: string; order_number: string; customer_name: string | null; locked: boolean; may_decide: boolean; compared_with: string; version: string;
  materials: Material[]; supplement_total: string;
  decisions: { id: string; part_name: string; kind: string; quantity: string; unit: string; unit_price: string | null; amount: string | null; separate: boolean;
    calculation: string; reason: string | null; created_by: string | null; created_at: string; reversed_at: string | null; reversed_by: string | null; reversed_reason: string | null }[];
  documents: { id: string; kind: string; system: string; reference: string; net_amount: string | null; created_at: string; withdrawn_at: string | null;
    withdrawn_reason: string | null; lines: { part_id: string; part_name: string; quantity: string; unit: string }[] }[];
  questions: Question[];
  text_hints: { text: string; part_id: string | null; quantity: string | null }[];
  steps: { step: string; title: string; owner: string; done: boolean; at: string | null; by: string | null; details: string[]; optional?: boolean; warning?: string }[];
};

const SOURCE_TEXT: Record<string, string> = { withdrawal: "Uttag", return: "Retur", document: "Dokument", basis: "Underlag" };
const KIND_TEXT: Record<string, string> = { received: "Mottaget underlag", invoice: "Faktura", credit: "Kredit" };
const DEVIATION_TEXT: Record<string, string> = { open: "Öppen", investigating: "Utreds", approved: "Godkänd", resolved: "Löst", dismissed: "Avfärdad", rejected: "Avfärdad" };

export function BasisList() {
  const { data, waiting } = useAddon<{ work_order_id: string; order_number: string; description: string | null; differences: string[]; open_questions: number }[]>("/basis-control");
  return (
    <Page title="Kontroll av underlag" lead="Klara ordrar. Det som inte stämmer står först.">
      {!data ? waiting : data.length === 0 ? <Empty>Inga klara ordrar än.</Empty> : (
        <ul className="addon-rows job-card">
          {data.map((each) => (
            <li key={each.work_order_id} className="addon-head">
              <div>
                <strong><OrderLink to={orderAddonPath(each.work_order_id, "underlag")} number={each.order_number} /></strong>
                <div className="addon-muted">{each.description}</div>
                {each.differences.map((text) => <div key={text}>{text}</div>)}
              </div>
              {each.open_questions > 0 && <span className="addon-tag warn">Väntar på teknikern</span>}
              <span className={`addon-tag${each.differences.length ? " bad" : ""}`}>{each.differences.length ? "Stämmer inte" : "Stämmer"}</span>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function MaterialRow({ line, control, action }: { line: Material; control: Control; action: Action }) {
  const [quantity, setQuantity] = useState("");
  const path = `/basis-control/${control.work_order_id}`;
  const short = line.missing !== null && Number(line.missing) > 0;
  const amount = typedNumber(quantity || line.missing || "");
  const decide = (kind: string, reason: string | null, message: string) =>
    action.send("POST", `${path}/decisions`, { part_id: line.part_id, kind, quantity: amount, version: control.version, reason }, message);
  return (
    <li>
      <div className="addon-head">
        <div>
          <strong>{line.part_name}</strong> <span className="addon-muted">{line.article_number}</span>
        </div>
        {line.deviation && (
          <Link className="addon-tag" to={`${PATHS.deviations}/${line.deviation.id}`}>
            Avvikelse: {DEVIATION_TEXT[line.deviation.status] ?? line.deviation.status}
          </Link>
        )}
      </div>
      <p className={`addon-sum ${line.missing === "0" ? "ok" : "warn"}`}>{line.summary}</p>
      <p>{line.calculation}</p>
      <details>
        <summary>Källor ({line.sources.length})</summary>
        <ul>
          {line.sources.map((source) => (
            <li key={`${source.kind}-${source.id}`}>
              {SOURCE_TEXT[source.kind]}: {amountText(source.quantity, source.unit ?? line.unit)}
              {source.location_name ? `, ${source.location_name}` : ""}
              {source.reference ? `, ${source.reference}` : ""}
              {source.user_name ? `, ${source.user_name}` : ""}
              {source.created_at ? `, ${formatDateTime(source.created_at)}` : ""}
            </li>
          ))}
        </ul>
      </details>
      {short && !control.may_decide && <p className="job-note">Ordern är öppen. Lägg materialet på själva ordern i stället.</p>}
      {short && control.may_decide && (
        <div className="addon-form">
          <Field label={`Mängd att hantera (${line.unit})`}>
            <input inputMode="decimal" value={quantity || (line.missing ?? "").replace(".", ",")} onChange={(event) => setQuantity(event.target.value)} />
          </Field>
          <div className="addon-actions">
            <button type="button" className="button primary" disabled={action.busy || !amount} onClick={() => void decide("supplement", null, "Underlaget är kompletterat. Lagret är oförändrat.")}>
              Komplettera underlag
            </button>
            <WithReason label="Markera som inkluderat" ask="Var ingår det?" busy={action.busy || !amount} onSave={(reason) => decide("included", reason, "Markerat som inkluderat.")} />
            <WithReason label="Ska inte debiteras" ask="Varför inte?" busy={action.busy || !amount} onSave={(reason) => decide("rejected", reason, "Avfärdat med motivering.")} />
            <WithReason
              label="Be teknikern kontrollera" ask="Vad ska teknikern svara på?" busy={action.busy}
              onSave={(question) => action.send("POST", `${path}/questions`, { part_id: line.part_id, question }, "Frågan är skickad till teknikern.")}
            />
          </div>
        </div>
      )}
    </li>
  );
}

/** What the other system shows. Starts from Havra's own rows, to correct. */
function DocumentForm({ control, action }: { control: Control; action: Action }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("received");
  const [system, setSystem] = useState("");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  if (!open) return <button type="button" className="button secondary" onClick={() => setOpen(true)}>Registrera underlag eller faktura</button>;
  const lines = control.materials.flatMap((line) => {
    const quantity = typedNumber(quantities[line.part_id] ?? line.used);
    return quantity ? [{ part_id: line.part_id, quantity, unit: line.unit }] : [];
  });
  const net = amount.trim() ? typedNumber(amount, 2) : null;
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .send("POST", `/basis-control/${control.work_order_id}/documents`, { kind, system, reference, net_amount: net, lines }, "Dokumentet är registrerat och jämfört.")
          .then((saved) => saved && setOpen(false));
      }}
    >
      <p className="addon-muted">Skriv av det som står i mottagarens system. Inget skickas eller bokförs härifrån.</p>
      <div className="addon-fields">
        <Field label="Vad är det?">
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            {Object.entries(KIND_TEXT).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field label="System"><input value={system} onChange={(event) => setSystem(event.target.value)} maxLength={50} placeholder="t.ex. Pyramid" /></Field>
        <Field label="Nummer"><input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={100} /></Field>
        <Field label="Belopp utan moms (frivilligt)"><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
        {control.materials.map((line) => (
          <Field key={line.part_id} label={`${line.part_name} (${line.unit}), 0 om den saknas`}>
            <input inputMode="decimal" value={quantities[line.part_id] ?? line.used.replace(".", ",")} onChange={(event) => setQuantities({ ...quantities, [line.part_id]: event.target.value })} />
          </Field>
        ))}
      </div>
      <div className="addon-actions">
        <button type="submit" className="button primary" disabled={action.busy || !system.trim() || !reference.trim() || (amount.trim() !== "" && !net)}>Spara och jämför</button>
        <button type="button" className="button ghost" onClick={() => setOpen(false)}>Avbryt</button>
      </div>
    </form>
  );
}

export function BasisOrder({ orderId }: { orderId: string }) {
  const { data: control, waiting, reload } = useAddon<Control>(`/basis-control/${orderId}`);
  const action = useAction();
  if (!control) return waiting;
  const path = `/basis-control/${orderId}`;
  const waitingAnswers = control.questions.filter((each) => !each.answer);
  return (
    <>
      {action.result}
      <Card
        title="Material"
        lead={control.compared_with === "documents" ? "Jämfört med registrerade dokument." : "Jämfört med Havras eget underlag. Registrera mottagarens underlag för att jämföra mot det."}
      >
        {control.locked && <p className="job-note warn">Ordern är fakturerad. En komplettering blir ett separat underlag, och fakturan ändras inte.</p>}
        {control.materials.length === 0 ? <Empty>Inget material på ordern.</Empty> : (
          <ul className="addon-rows">
            {control.materials.map((line) => <MaterialRow key={`${line.part_id}-${control.version}`} line={line} control={control} action={action} />)}
          </ul>
        )}
        <button type="button" className="button ghost small" onClick={reload}>Uppdatera</button>
      </Card>

      {(control.text_hints.length > 0 || control.questions.length > 0) && (
        <Card title="Frågor" lead="Det som bara står i texten debiteras aldrig av sig självt. Teknikern bekräftar först.">
          <ul className="addon-rows">
            {control.text_hints.map((hint) => (
              <li key={hint.text}>
                {hint.text}
                <div className="addon-actions">
                  <button type="button" className="button secondary small" disabled={action.busy} onClick={() => void action.send("POST", `${path}/questions`, { part_id: hint.part_id, question: `Användes detta? ${hint.text}` }, "Frågan är skickad till teknikern.")}>
                    Be teknikern kontrollera
                  </button>
                </div>
              </li>
            ))}
            {control.questions.map((each) => (
              <li key={each.id}>
                <strong>{each.question}</strong>
                <div>{each.answer ? `${ANSWERS.find((one) => one.value === each.answer)?.label}${each.quantity ? `: ${amountText(each.quantity, each.unit ?? "")}` : ""}${each.comment ? `. ${each.comment}` : ""}` : "Väntar på svar"}</div>
                <div className="addon-muted">{each.answer ? each.answered_by : `Till ${each.asked_to ?? "den som kan svara"}`}</div>
              </li>
            ))}
          </ul>
          {waitingAnswers.length > 0 && <p className="addon-muted">{waitingAnswers.length} obesvarade.</p>}
        </Card>
      )}

      {control.decisions.length > 0 && (
        <Card title="Åtgärder" lead={`Kompletteringar: ${formatMoney(control.supplement_total)}`}>
          <ul className="addon-rows">
            {control.decisions.map((each) => (
              <li key={each.id}>
                <div className="addon-head">
                  <strong>{DECISION_TEXT[each.kind]}: {amountText(each.quantity, each.unit)} {each.part_name}</strong>
                  {each.amount && <span>{formatMoney(each.amount)}</span>}
                </div>
                <div className="addon-muted">{each.created_by}, {formatDateTime(each.created_at)}{each.separate ? ", separat underlag" : ""}</div>
                {each.reason && <div>{each.reason}</div>}
                <div>{each.calculation}</div>
                {each.reversed_at ? (
                  <p className="job-note">Ångrad av {each.reversed_by}: {each.reversed_reason}</p>
                ) : (
                  <WithReason label="Ångra" ask="Varför ångras det?" busy={action.busy} onSave={(reason) => action.send("POST", `${path}/decisions/${each.id}/reverse`, { reason }, "Åtgärden är ångrad. Historiken är kvar.")} />
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Ekonomisk avstämning" lead="Från godkänd version till faktura och kredit.">
        <ul className="addon-rows">
          {control.steps.filter((step) => step.done || !step.optional).map((step) => (
            <li key={step.step}>
              <div className="addon-head">
                <strong>{step.title}</strong>
                <span className={`addon-tag${step.warning ? " bad" : step.done ? "" : " warn"}`}>{step.warning ? "Okänt utfall" : step.done ? "Klart" : "Saknas"}</span>
              </div>
              <div className="addon-muted">{[step.owner, step.by, step.at && formatDateTime(step.at)].filter(Boolean).join(", ")}</div>
              {step.details.map((text) => <div key={text}>{text}</div>)}
              {step.warning && <p className="job-note warn">{step.warning}</p>}
            </li>
          ))}
        </ul>
        {control.documents.map((each) => (
          <div key={each.id}>
            <p>
              <strong>{KIND_TEXT[each.kind]}: {each.system} {each.reference}</strong>{" "}
              <span className="addon-muted">{each.lines.map((line) => `${amountText(line.quantity, line.unit)} ${line.part_name}`).join(", ")}</span>
            </p>
            {each.withdrawn_at ? <p className="job-note">Borttaget: {each.withdrawn_reason}</p> : (
              <WithReason label="Ta bort dokumentet" ask="Varför stämmer det inte?" busy={action.busy} onSave={(reason) => action.send("POST", `${path}/documents/${each.id}/withdraw`, { reason }, "Dokumentet räknas inte längre.")} />
            )}
          </div>
        ))}
        <DocumentForm key={control.version} control={control} action={action} />
      </Card>
    </>
  );
}

function AnswerForm({ question, action }: { question: Question; action: Action }) {
  const [answer, setAnswer] = useState("");
  const [quantity, setQuantity] = useState("");
  const [comment, setComment] = useState("");
  const amount = typedNumber(quantity);
  return (
    <form
      className="addon-form"
      onSubmit={(event) => {
        event.preventDefault();
        void action.send("POST", `/questions/${question.id}/answer`, { answer, quantity: answer === "used" ? amount : null, comment: comment.trim() || null }, "Svaret är sparat.");
      }}
    >
      <Field label="Ditt svar">
        <select value={answer} onChange={(event) => setAnswer(event.target.value)}>
          <option value="">Välj</option>
          {ANSWERS.map((each) => <option key={each.value} value={each.value}>{each.label}</option>)}
        </select>
      </Field>
      {answer === "used" && <Field label={`Hur mycket?${question.unit ? ` (${question.unit})` : ""}`}><input inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></Field>}
      <Field label="Kommentar (frivilligt)"><input value={comment} onChange={(event) => setComment(event.target.value)} maxLength={2000} /></Field>
      <button type="submit" className="button primary" disabled={action.busy || !answer || (answer === "used" && !amount)}>Svara</button>
    </form>
  );
}

export function QuestionList() {
  const { data, waiting } = useAddon<Question[]>("/questions");
  const action = useAction();
  return (
    <Page title="Frågor till teknikern" lead="Ditt svar bokför inget. Kontoret avgör vad som händer sedan.">
      {action.result}
      {!data ? waiting : data.length === 0 ? <Empty>Inga frågor väntar.</Empty> : data.map((each) => (
        <Card key={each.id} title={each.question}>
          <p><OrderLink to={orderAddonPath(each.work_order_id)} number={each.order_number} /> <span className="addon-muted">{[each.part_name, each.asked_by && `fråga från ${each.asked_by}`, formatDateTime(each.asked_at)].filter(Boolean).join(", ")}</span></p>
          {each.answer ? <p>{ANSWERS.find((one) => one.value === each.answer)?.label}</p> : <AnswerForm question={each} action={action} />}
        </Card>
      ))}
    </Page>
  );
}

type Check = {
  not_delivered: { part_id: string; part_name: string; quantity: string; unit: string; status: string; source: string }[];
  not_on_basis: { part_id: string; part_name: string; summary: string; calculation: string }[];
  text_suggests: { text: string; part_id: string | null }[]; fixed_price: boolean; compared_with: string;
};

export function MaterialCheck({ orderId, mayInvoice }: { orderId: string; mayInvoice: boolean }) {
  const { data, waiting } = useAddon<Check>(`/material-check/${orderId}`);
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  if (!data) return waiting;
  const name = (id: string | null) => parts.find((each) => each.id === id)?.name;
  return (
    <>
      <Card title="1. Inte levererat än" lead="Beställt till jobbet men inte mottaget. Det är inget uttag och ska inte debiteras.">
        {data.not_delivered.length === 0 ? <Empty>Inget väntar på leverans.</Empty> : (
          <ul>{data.not_delivered.map((each) => <li key={each.part_id}>{amountText(each.quantity, each.unit)} {each.part_name} <span className="addon-muted">{each.source}, {each.status === "ordered" ? "beställt" : "inte beställt"}</span></li>)}</ul>
        )}
      </Card>
      <Card title="2. Uttaget men inte på underlaget">
        {data.not_on_basis.length === 0 ? <Empty>Allt uttaget material finns med.</Empty> : (
          <ul>{data.not_on_basis.map((each) => <li key={each.part_id}><strong>{each.part_name}: {each.summary}</strong><div>{each.calculation}</div></li>)}</ul>
        )}
        {mayInvoice && data.not_on_basis.length > 0 && <Link className="button secondary" to={orderAddonPath(orderId, "underlag")}>Rätta underlaget</Link>}
      </Card>
      <Card title="3. Texten tyder på att något användes" lead="Registrera det som användes. Det är en egen fråga om kunden ska betala för det.">
        {data.fixed_price && <p className="job-note">Jobbet har fast pris: material registreras för lagrets skull, utan att kunden betalar extra.</p>}
        {data.text_suggests.length === 0 ? <Empty>Texten nämner inget som saknas.</Empty> : (
          <ul>{data.text_suggests.map((each) => <li key={each.text}>{each.text} {name(each.part_id) && <span className="addon-muted">({name(each.part_id)})</span>}</li>)}</ul>
        )}
      </Card>
    </>
  );
}
