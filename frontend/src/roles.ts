export type UserRole =
  | "platform_admin"
  | "customer_admin"
  | "technician"
  | "viewer";

export const ROLE_LABELS: Record<UserRole, string> = {
  platform_admin: "Plattformsadministratör",
  customer_admin: "Kundadministratör",
  technician: "Tekniker",
  viewer: "Läsare",
};

export function roleLabel(role: UserRole): string {
  return ROLE_LABELS[role] ?? role;
}

// Roles with access to the Workshop module (platform admins are denied).
export const WORKSHOP_ROLES: readonly UserRole[] = ["customer_admin", "technician", "viewer"];

// Mirror backend/app/security/permissions.py (ROLE_PERMISSIONS); the
// backend stays the authority. Used to hide menu items a role cannot use.

/** USE_AI: the AI assistant and conversations. Viewers lack it. */
export function canUseAiAssistant(role: UserRole): boolean {
  return role === "platform_admin" || role === "customer_admin" || role === "technician";
}

/** MANAGE_KNOWLEDGE: listing and uploading documents. */
export function canManageDocuments(role: UserRole): boolean {
  return role === "platform_admin" || role === "customer_admin";
}

/**
 * The page a user lands on after signing in: the work orders for the
 * workshop roles ("Mina jobb" for a technician, the office's list for the
 * others), the AI assistant for a platform admin.
 */
export function startPageForRole(role: UserRole): "jobs" | "chat" {
  return WORKSHOP_ROLES.includes(role) ? "jobs" : "chat";
}

/** Menu name of the work order page: the technician sees their own jobs. */
export function jobsPageLabel(role: UserRole): string {
  return role === "technician" ? "Mina jobb" : "Arbetsordrar";
}

/**
 * Roles the current user may give a listed user in the user list.
 *
 * Mirrors the backend rules (the backend stays the authority):
 * - a customer admin may only assign technician or viewer;
 * - a platform admin may assign platform_admin to users without a tenant,
 *   and the tenant roles to users with one.
 */
export function assignableRoles(
  currentRole: UserRole | undefined,
  listedUserTenantId: string | null,
): UserRole[] {
  if (currentRole === "customer_admin") return ["technician", "viewer"];
  if (listedUserTenantId === null) return ["platform_admin"];
  return ["customer_admin", "technician", "viewer"];
}

/**
 * Whether the listed user's role can be changed from the user list.
 *
 * A role that is not among the assignable roles (e.g. a customer admin seen
 * by a customer admin) must be shown as text: a select without a matching
 * option would display its first option instead of the real role.
 */
export function canChangeRole(
  currentRole: UserRole | undefined,
  listedUserRole: UserRole,
  listedUserTenantId: string | null,
): boolean {
  return assignableRoles(currentRole, listedUserTenantId).includes(listedUserRole);
}
