import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, FileText, Pencil, RotateCcw } from "lucide-react";
import type { ApiRequest, WorkshopUser } from "../shared/types";
import { byUserLabel, type UserDirectory } from "../shared/utils";
import DownloadButton from "../shared/DownloadButton";
import { formatQuantity } from "../shared/quantities";
import { CHARGE_UNITS, formatClock, formatMoney } from "../shared/jobLogic";
import {
  RATE_SOURCE_TEXT,
  basisGroups,
  basisText,
  billingParty,
  chargeChange,
  decimalInput,
  formatPercent,
  laborChange,
  moneyInput,
  partPriceChange,
  workDoneText,
  type Change,
} from "./billingLogic";
import type { ChargeKind, InvoiceBasisLine, JobDetail } from "../shared/jobTypes";

type Act = (run: () => Promise<unknown>, fallback: string, success?: string) => Promise<boolean>;

type Props = {
  apiRequest: ApiRequest;
  detail: JobDetail;
  busy: boolean;
  // Manages work orders: adjusts the basis of a completed job, reopens it.
  isOffice: boolean;
  canInvoice: boolean;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  // Runs a change, reloads the job and shows the outcome.
  act: Act;
  onCopied: (copied: boolean) => void;
};

const lineKey = (line: InvoiceBasisLine) => `${line.kind}:${line.ref_id ?? ""}`;

// The invoice basis of a completed job: the office's billing queue. Every
// row can be adjusted before the job is invoiced (hours, the rate, travel,
// the price of a part); the backend logs each change. Once invoiced the
// basis is frozen and shown as it was invoiced.
function BillingPanel({ apiRequest, detail, busy, isOffice, canInvoice, currentUser, directory, act, onCopied }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const job = detail.work_order;
  const basis = detail.basis;
  const customer = detail.customer;
  const machine = detail.machine;
  const jobPath = `/workshop/work-orders/${job.id}`;
  const mayAdjust = isOffice && job.status === "completed";
  const discount = Number(basis.parts_discount_percent);
  const party = billingParty(basis, customer, machine, job.work_text);
  const facts = detail.invoice_facts;
  const done = facts ? workDoneText(facts) : null;
  // Suspected leakage, checked by the backend before invoicing: many hours
  // without material, 0 kr rows, low margin, hours under the clock.
  const [warnings, setWarnings] = useState<{ code: string; text: string }[]>([]);
  const checkKey = `${job.id}:${job.status}:${basis.net_amount}`;
  useEffect(() => {
    if (!canInvoice || job.status !== "completed") return;
    let cancelled = false;
    (apiRequest(`/workshop/work-orders/${job.id}/billing-check`) as Promise<{ warnings: { code: string; text: string }[] }>).then(
      (result) => {
        if (!cancelled) setWarnings(result.warnings);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      setWarnings([]);
    };
    // checkKey covers the job, its status and its total.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiRequest, canInvoice, checkKey]);

  async function save(path: string, method: "PATCH" | "PUT", change: Change, fallback: string, success: string) {
    if ("problem" in change || change.body === null) return;
    const body = change.body;
    if (await act(() => apiRequest(path, { method, body: JSON.stringify(body) }), fallback, success)) setEditing(null);
  }

  function editor(line: InvoiceBasisLine) {
    const cancel = () => setEditing(null);
    if (line.kind === "labor") {
      return (
        <LineEditor
          fields={[
            { label: "Debiterade timmar", value: decimalInput(job.billed_hours ?? line.quantity), suffix: "h" },
            {
              label: "Timpris för ordern",
              value: basis.rate_source === "order" ? moneyInput(job.hourly_rate) : "",
              placeholder: customer?.hourly_rate ? "Tomt: kundens timpris" : "Tomt: företagets timpris",
              suffix: "kr/h",
            },
          ]}
          hint={`Klockan visade ${formatClock(job.worked_seconds)}.`}
          busy={busy}
          change={([hours = "", rate = ""]) => laborChange(job, hours, rate)}
          onSave={(change) => save(jobPath, "PATCH", change, "Kunde inte ändra arbetet.", "Arbetet är ändrat. Ändringen är loggad.")}
          onCancel={cancel}
        />
      );
    }
    if (line.kind === "part") {
      const part = detail.lines.find((item) => item.part_id === line.ref_id);
      if (!part) return null;
      return (
        <LineEditor
          fields={[
            {
              label: `Pris per ${part.unit} på ordern`,
              value: part.price_adjusted ? moneyInput(part.unit_price) : "",
              placeholder: `Tomt: listpris ${moneyInput(part.list_price ?? part.unit_price)} kr`,
              suffix: "kr",
            },
          ]}
          hint={discount > 0 ? `Kundens rabatt ${formatPercent(discount)} dras av från priset.` : undefined}
          busy={busy}
          change={([price = ""]) => partPriceChange(part, price)}
          onSave={(change) =>
            save(`${jobPath}/parts/${part.part_id}/price`, "PUT", change, "Kunde inte ändra priset.", "Priset är ändrat. Ändringen är loggad.")
          }
          onCancel={cancel}
        />
      );
    }
    const charge = detail.charges.find((item) => item.id === line.ref_id);
    if (!charge) return null;
    const unit = CHARGE_UNITS[charge.kind as ChargeKind];
    return (
      <LineEditor
        fields={[
          { label: "Antal", value: decimalInput(charge.quantity), suffix: unit },
          {
            label: `Pris per ${unit}`,
            value: charge.price_adjusted ? moneyInput(charge.unit_price) : "",
            placeholder: charge.price_adjusted || charge.unit_price === null ? "Tomt: företagets pris" : `Tomt: ${moneyInput(charge.unit_price)} kr`,
            suffix: "kr",
          },
        ]}
        busy={busy}
        change={([quantity = "", price = ""]) => chargeChange(charge, quantity, price)}
        onSave={(change) =>
          save(`${jobPath}/charges/${charge.id}`, "PATCH", change, "Kunde inte ändra raden.", "Raden är ändrad. Ändringen är loggad.")
        }
        onCancel={cancel}
      />
    );
  }

  function copy() {
    const text = basisText({ orderNumber: job.order_number, ...party, basis, facts: detail.invoice_facts });
    if (!navigator.clipboard) {
      onCopied(false);
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => onCopied(true),
      () => onCopied(false),
    );
  }

  const unpriced = basis.unpriced;
  return (
    <section className="job-card billing">
      <div className="job-row spread">
        <h2>{basis.frozen ? "Fakturerad" : "Underlag för faktura"}</h2>
        <span className="job-muted">Priser exkl. moms</span>
      </div>
      <p className="job-note">
        Timpris {formatMoney(basis.hourly_rate)} ({RATE_SOURCE_TEXT[basis.rate_source]})
        {discount > 0 ? ` · ${formatPercent(discount)} rabatt på artiklar` : ""}
      </p>
      {basis.frozen && party.customer && party.customer.name !== customer?.name && (
        <p className="job-note">Fakturerad till {party.customer.name}</p>
      )}
      {party.customer?.terms && <p className="job-note">Villkor: {party.customer.terms}</p>}
      {isOffice && facts && (facts.customer_number || facts.customer_reference || done) && (
        <p className="job-note">
          {[
            facts.customer_number && `Kundnr ${facts.customer_number}`,
            facts.customer_reference && `Er referens: ${facts.customer_reference}`,
            done && `Utfört ${done}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}

      {basisGroups(basis.lines).map((group) => (
        <section key={group.category} className={`basis-group ${group.category}`} aria-label={group.title}>
          {group.category !== "labor" && (
            <div className="basis-group-head">
              <h3>{group.title}</h3>
              <span>{formatMoney(group.subtotal)}</span>
            </div>
          )}
          <ul className="basis-lines">
            {group.lines.map((line) => {
              const key = lineKey(line);
              return (
                <li key={key}>
                  <div className="basis-line">
                    <div className="line-name">
                      <strong>
                        {line.description}
                        {line.price_adjusted && <span className="adjusted-tag">Pris ändrat</span>}
                      </strong>
                      <small>
                        {line.article_number ? `${line.article_number} · ` : ""}
                        {formatQuantity(line.quantity, line.unit)}
                        {line.unit_price !== null ? ` à ${formatMoney(line.unit_price)}` : ""}
                        {Number(line.discount_percent) > 0 ? ` · rabatt ${formatPercent(line.discount_percent)}` : ""}
                      </small>
                    </div>
                    <div className="line-amount">
                      {line.amount !== null ? formatMoney(line.amount) : <span className="missing-price">Pris saknas</span>}
                    </div>
                    {mayAdjust && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Ändra ${line.description}`}
                        aria-expanded={editing === key}
                        disabled={busy}
                        onClick={() => setEditing(editing === key ? null : key)}
                      >
                        <Pencil size={16} />
                      </button>
                    )}
                  </div>
                  {editing === key && editor(line)}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <dl className="sums">
        <dt>Summa exkl. moms</dt>
        <dd>{formatMoney(basis.net_amount)}</dd>
        <dt>Moms {formatPercent(basis.vat_percent)}</dt>
        <dd>{formatMoney(basis.vat_amount)}</dd>
        <dt className="sum-total">Att betala</dt>
        <dd className="sum-total">{formatMoney(basis.total_amount)}</dd>
      </dl>
      {unpriced > 0 && (
        <p className="job-note warn">
          {unpriced === 1 ? "En rad saknar" : `${unpriced} rader saknar`} pris och ingår inte i summan.
          {mayAdjust ? " Sätt ett pris med pennan innan ordern markeras fakturerad." : ""}
        </p>
      )}
      <p className="job-note">
        Klockan visade {formatClock(job.worked_seconds)}
        {job.completed_at ? `, klar ${job.completed_at.slice(0, 10)}` : ""}
        {job.invoiced_at ? `, fakturerad ${job.invoiced_at.slice(0, 10)}` : ""}
        {job.invoiced_by ? ` av ${byUserLabel(job.invoiced_by, currentUser, directory)}` : ""}.
      </p>
      {mayAdjust && <p className="job-note">Ändringar i underlaget sparas i ändringsloggen.</p>}
      {warnings.length > 0 && (
        <div className="job-note warn billing-check" role="status">
          <strong>Kontrollera innan ni fakturerar</strong>
          <ul>
            {warnings.map((warning) => (
              <li key={`${warning.code}:${warning.text}`}>{warning.text}</li>
            ))}
          </ul>
          <small>Bara för kontoret. Står aldrig på kundens underlag.</small>
        </div>
      )}

      {isOffice && (
        <div className="job-actions">
          <button type="button" className="button secondary" onClick={copy}>
            <Copy size={18} /> Kopiera underlag
          </button>
          <DownloadButton
            className="button secondary"
            fetchFile={() => apiRequest(`${jobPath}/invoice-basis.pdf`)}
            fileName={`fakturaunderlag-${job.order_number}.pdf`}
          >
            <FileText size={18} /> Fakturaunderlag (PDF)
          </DownloadButton>
          {canInvoice && job.status === "completed" && (
            <button
              type="button"
              className="button primary"
              disabled={busy || unpriced > 0}
              onClick={() =>
                act(
                  () => apiRequest(`${jobPath}/invoiced`, { method: "POST" }),
                  "Kunde inte markera som fakturerad.",
                  "Markerad som fakturerad. Underlaget är låst.",
                )
              }
            >
              <Check size={18} /> Markera fakturerad
            </button>
          )}
          {job.status === "completed" && (
            <button
              type="button"
              className="button ghost"
              disabled={busy}
              onClick={() =>
                act(
                  () => apiRequest(`${jobPath}/reopen`, { method: "POST" }),
                  "Kunde inte öppna arbetsordern igen.",
                  "Arbetsordern är öppen igen.",
                )
              }
            >
              <RotateCcw size={18} /> Öppna igen
            </button>
          )}
        </div>
      )}
    </section>
  );
}

type Field = { label: string; value: string; placeholder?: string; suffix: string };

// The inline form under a row: its fields, the problem with what is typed,
// Spara and Avbryt.
function LineEditor({
  fields,
  hint,
  busy,
  change,
  onSave,
  onCancel,
}: {
  fields: Field[];
  hint?: string;
  busy: boolean;
  change: (values: string[]) => Change;
  onSave: (change: Change) => Promise<void>;
  onCancel: () => void;
}) {
  const [values, setValues] = useState(() => fields.map((field) => field.value));
  const result = change(values);
  const problem = "problem" in result ? result.problem : "";
  const unchanged = !("problem" in result) && result.body === null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || unchanged || busy) return;
    void onSave(result);
  }

  return (
    <form className="basis-edit" onSubmit={submit}>
      <div className="job-row wrap">
        {fields.map((field, index) => (
          <label key={field.label} className="job-field grow">
            <span>
              {field.label} ({field.suffix})
            </span>
            <input
              value={values[index]}
              inputMode="decimal"
              placeholder={field.placeholder}
              aria-invalid={problem !== ""}
              // The first field gets the focus when the row opens.
              autoFocus={index === 0}
              onChange={(event) => setValues(values.map((value, i) => (i === index ? event.target.value : value)))}
            />
          </label>
        ))}
      </div>
      {hint && <p className="job-note">{hint}</p>}
      {problem && <p className="job-note warn">{problem}</p>}
      <div className="job-row">
        <button type="submit" className="button primary" disabled={busy || problem !== "" || unchanged}>
          Spara
        </button>
        <button type="button" className="button ghost" onClick={onCancel}>
          Avbryt
        </button>
      </div>
    </form>
  );
}

export default BillingPanel;
