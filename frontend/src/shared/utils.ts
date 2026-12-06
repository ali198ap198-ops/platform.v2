import type { ReconciliationStatus, WorkshopUser } from "./types";
import { formatSigned } from "./quantities.ts";

export function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

// Emails of the users referenced in the tenant's workshop records, by id
// (GET /workshop/users). Users outside the tenant are never included.
export type UserDirectory = ReadonlyMap<string, string>;

export const EMPTY_USER_DIRECTORY: UserDirectory = new Map();

export function buildUserDirectory(users: { id: string; email: string }[]): UserDirectory {
  return new Map(users.map((user) => [user.id, user.email]));
}

// "Du" for the signed-in user, the email for known users, and
// "Okänd användare" for users the directory does not contain.
export function userLabel(
  userId: string | null,
  currentUser: Pick<WorkshopUser, "id">,
  directory: UserDirectory = EMPTY_USER_DIRECTORY,
): string {
  if (!userId) return "–";
  if (userId === currentUser.id) return "Du";
  return directory.get(userId) ?? "Okänd användare";
}

// The same after "av" (by): "av dig", "av kontor@firma.se", "av okänd
// användare".
export function byUserLabel(
  userId: string | null,
  currentUser: Pick<WorkshopUser, "id">,
  directory: UserDirectory = EMPTY_USER_DIRECTORY,
): string {
  if (userId && userId === currentUser.id) return "dig";
  const label = userLabel(userId, currentUser, directory);
  return directory.has(userId ?? "") ? label : label.toLowerCase();
}

// Reconciliations registered before created_by was recorded have no creator.
export const UNKNOWN_CREATOR_LABEL = "Okänd (före spårning)";

// Who registered a reconciliation. Like userLabel, but a missing creator
// means a historical record, not "no user".
export function creatorLabel(
  userId: string | null,
  currentUser: Pick<WorkshopUser, "id">,
  directory: UserDirectory = EMPTY_USER_DIRECTORY,
): string {
  if (!userId) return UNKNOWN_CREATOR_LABEL;
  return userLabel(userId, currentUser, directory);
}

export const RECONCILIATION_STATUS_LABELS: Record<ReconciliationStatus, string> = {
  pending: "Väntar på granskning",
  approved: "Godkänd",
  rejected: "Avslagen",
};

export function formatDifference(expected: number, actual: number): string {
  return formatSigned(actual - expected);
}

export function indexById<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}
