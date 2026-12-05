// The audit log (GET /audit-log, backend/app/audit): who changed users,
// roles, passwords, prices, hours, invoicing, removed travel rows and
// photos, stock count approvals, and how parts are traced (batches, serial
// numbers, best-before dates).

import { CHARGE_LABELS, formatCharge, PHOTO_KIND_LABELS } from "../jobs/jobLogic.ts";
import type { ChargeKind, PhotoKind } from "../jobs/types";
import { roleLabel, type UserRole } from "../roles.ts";

export type AuditEntry = {
  id: string;
  created_at: string;
  tenant_id: string | null;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown>;
  request_id: string | null;
};

// The filters offered on the page, as the backend's action names.
export const AUDIT_FILTERS: ReadonlyArray<{ label: string; actions: readonly string[] }> = [
  {
    label: "Användare och roller",
    actions: [
      "tenant.created",
      "user.created",
      "user.role_changed",
      "user.deactivated",
      "user.activated",
    ],
  },
  {
    label: "Lösenord och inloggning",
    actions: ["user.password_reset", "user.password_changed", "session.reuse_detected"],
  },
  { label: "Priser", actions: ["part.price_changed"] },
  {
    label: "Arbetsordrar och fakturering",
    actions: [
      "work_order.hours_adjusted",
      "work_order.reopened",
      "work_order.invoiced",
      "work_order.charge_removed",
      "work_order.photo_removed",
    ],
  },
  {
    label: "Inventering",
    actions: [
      "reconciliation.approved",
      "reconciliation.rejected",
      "stock_count.approved",
      "stock_count.recount_requested",
      "stock_count.cancelled",
    ],
  },
  { label: "Batcher och serienummer", actions: ["part.tracking_changed", "stock_lot.changed"] },
];

const TRACKING_TEXT: Record<string, string> = {
  none: "ingen spårning",
  batch: "batchnummer",
  serial: "serienummer",
};

function tracking(value: unknown): string {
  return typeof value === "string" ? TRACKING_TEXT[value] ?? value : "–";
}

export const PAGE_SIZE = 50;

function text(value: unknown): string {
  return value === null || value === undefined ? "–" : String(value);
}

// "125.50" -> "125,50", the Swedish decimal comma.
export function swedishNumber(value: unknown): string {
  return text(value).replace(".", ",");
}

function role(value: unknown): string {
  return typeof value === "string" ? roleLabel(value as UserRole) : "–";
}

// A difference with its sign. Older entries hold numbers, newer ones text
// (quantities can have decimals): "2" -> "+2", "-0.5" -> "-0,5".
function signed(value: unknown): string {
  const number = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (Number.isNaN(number) || value === "") return text(value);
  return `${number > 0 ? "+" : ""}${swedishNumber(value)}`;
}

// Travel rows and photos can be removed by the office as well as by whoever
// added them; say so when it was someone else's.
function addedByOther(entry: AuditEntry): string {
  const by = entry.details.added_by;
  return typeof by === "string" && by !== entry.actor_id ? ", tillagd av en annan användare" : "";
}

// One sentence in Swedish describing what was done.
export function describeEntry(entry: AuditEntry): string {
  const d = entry.details;
  switch (entry.action) {
    case "tenant.created":
      return `Skapade kundmiljön ${text(d.name)}`;
    case "user.created":
      return `Skapade användaren ${text(d.email)} (${role(d.role)})`;
    case "user.role_changed":
      return `Ändrade rollen för ${text(d.email)} från ${role(d.from)} till ${role(d.to)}`;
    case "user.deactivated":
      return `Inaktiverade ${text(d.email)}`;
    case "user.activated":
      return `Aktiverade ${text(d.email)} igen`;
    case "user.password_reset":
      return `Satte ett nytt lösenord för ${text(d.email)}`;
    case "user.password_changed":
      return "Bytte sitt eget lösenord";
    case "session.reuse_detected":
      return `En kopierad inloggning upptäcktes för ${text(d.email)}. Alla dess sessioner avslutades.`;
    case "part.price_changed": {
      const which = d.price === "purchase" ? "inköpspriset" : "försäljningspriset";
      const amount = (value: unknown) => (value === null ? "inget" : `${swedishNumber(value)} kr`);
      return `Ändrade ${which} på ${text(d.article_number)} från ${amount(d.from)} till ${amount(d.to)}`;
    }
    case "work_order.hours_adjusted":
      return `Justerade timmarna på order ${text(d.order_number)} från ${swedishNumber(d.from)} h till ${swedishNumber(d.to)} h`;
    case "work_order.reopened":
      return `Öppnade order ${text(d.order_number)} igen`;
    case "work_order.invoiced":
      return `Markerade order ${text(d.order_number)} som fakturerad (${swedishNumber(d.billed_hours)} h)`;
    case "work_order.charge_removed": {
      const kind = d.kind as ChargeKind;
      const row = kind in CHARGE_LABELS ? `${CHARGE_LABELS[kind]} ${formatCharge(kind, text(d.quantity))}` : text(d.kind);
      return `Tog bort raden ${row} från order ${text(d.order_number)}${addedByOther(entry)}`;
    }
    case "work_order.photo_removed": {
      const kind = d.kind as PhotoKind;
      const label = kind in PHOTO_KIND_LABELS ? PHOTO_KIND_LABELS[kind].toLowerCase() : text(d.kind);
      return `Tog bort ett foto (${label}) från order ${text(d.order_number)}${addedByOther(entry)}`;
    }
    case "reconciliation.approved":
    case "reconciliation.rejected": {
      const verb = entry.action === "reconciliation.approved" ? "Godkände" : "Avslog";
      const lot = d.lot ? ` av ${text(d.lot)}` : "";
      return `${verb} en räkning${lot}: ${swedishNumber(d.counted)} räknade mot ${swedishNumber(d.expected)} i systemet (${signed(d.difference)})`;
    }
    case "stock_count.approved": {
      const adjusted = Number(d.adjusted);
      const value = Number(d.value);
      return (
        `Godkände inventeringen ${text(d.name)}: ${swedishNumber(d.lines)} rader, ` +
        `${swedishNumber(d.adjusted)} ${adjusted === 1 ? "saldo" : "saldon"} justerade` +
        (value ? ` (${signed(d.value)} kr)` : "")
      );
    }
    case "stock_count.recount_requested":
      return `Skickade ${swedishNumber(d.lines)} rader i inventeringen ${text(d.name)} på omräkning`;
    case "stock_count.cancelled":
      return `Avbröt inventeringen ${text(d.name)}`;
    case "part.tracking_changed":
      return (
        `Ändrade spårningen på ${text(d.article_number)} från ${tracking(d.from)} till ${tracking(d.to)}` +
        (d.tracks_best_before ? ", med bäst före-datum" : "")
      );
    case "stock_lot.changed":
      return `Rättade bäst före för ${text(d.lot)} (${text(d.article_number)}) från ${d.best_before_from ? text(d.best_before_from) : "inget"} till ${d.best_before_to ? text(d.best_before_to) : "inget"}`;
    default:
      return entry.action;
  }
}

// How a change without a user was made (details.via in the backend).
const VIA_LABELS: Record<string, string> = {
  kommandorad: "Kommandorad på servern",
  demodata: "Demodataskriptet",
};

// Who did it: the user's e-mail, a server command or script, or the system.
export function describeActor(entry: AuditEntry): string {
  if (entry.actor_email) return entry.actor_email;
  const via = entry.details.via;
  if (typeof via === "string") return VIA_LABELS[via] ?? via;
  return "Systemet";
}

// Query string for one page: newest first, older than `before`.
export function auditLogPath(actions: readonly string[] | null, before: string | null): string {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  for (const action of actions ?? []) params.append("action", action);
  if (before) params.set("before", before);
  return `/audit-log?${params.toString()}`;
}
