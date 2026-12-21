// Roles and permissions, mirrored from backend/app/security/permissions.py.
// The backend is the authority; this copy only decides what to show.
// tests/roles.test.ts fails if the two drift apart.

export type UserRole =
  | "platform_admin"
  | "customer_admin"
  | "workshop_manager"
  | "office"
  | "warehouse"
  | "technician"
  | "viewer";

export type Permission =
  | "manage_tenants"
  | "manage_users"
  | "view_data"
  | "use_ai"
  | "manage_knowledge"
  | "manage_integrations"
  | "work_on_jobs"
  | "manage_work_orders"
  | "invoice"
  | "manage_registry"
  | "manage_parts"
  | "receive_goods"
  | "move_stock"
  | "count_stock"
  | "approve_counts"
  | "view_audit_log"
  | "manage_feedback";

const ALL_PERMISSIONS: readonly Permission[] = [
  "manage_tenants",
  "manage_users",
  "view_data",
  "use_ai",
  "manage_knowledge",
  "manage_integrations",
  "work_on_jobs",
  "manage_work_orders",
  "invoice",
  "manage_registry",
  "manage_parts",
  "receive_goods",
  "move_stock",
  "count_stock",
  "approve_counts",
  "view_audit_log",
  "manage_feedback",
];

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  platform_admin: ALL_PERMISSIONS,
  customer_admin: [
    "manage_users",
    "view_data",
    "use_ai",
    "manage_knowledge",
    "manage_integrations",
    "work_on_jobs",
    "manage_work_orders",
    "invoice",
    "manage_registry",
    "manage_parts",
    "receive_goods",
    "move_stock",
    "count_stock",
    "approve_counts",
    "view_audit_log",
    "manage_feedback",
  ],
  // Leads the office, the store and the technicians and adds the users
  // below; no audit log and no problem reports.
  workshop_manager: [
    "manage_users",
    "view_data",
    "use_ai",
    "manage_knowledge",
    "manage_integrations",
    "work_on_jobs",
    "manage_work_orders",
    "invoice",
    "manage_registry",
    "manage_parts",
    "receive_goods",
    "move_stock",
    "count_stock",
    "approve_counts",
  ],
  office: [
    "view_data",
    "use_ai",
    "manage_work_orders",
    "invoice",
    "manage_registry",
    "receive_goods",
    "manage_integrations",
  ],
  warehouse: [
    "view_data",
    "use_ai",
    "work_on_jobs",
    "manage_parts",
    "receive_goods",
    "move_stock",
    "count_stock",
  ],
  technician: ["view_data", "use_ai", "work_on_jobs", "move_stock"],
  viewer: ["view_data"],
};

export function can(role: UserRole | undefined, permission: Permission): boolean {
  return role !== undefined && (ROLE_PERMISSIONS[role] ?? []).includes(permission);
}

export const ROLE_LABELS: Record<UserRole, string> = {
  platform_admin: "Plattformsadministratör",
  customer_admin: "Administratör",
  workshop_manager: "Verkmästare",
  office: "Kontor",
  warehouse: "Lagermedarbetare",
  technician: "Tekniker",
  viewer: "Läsare",
};

export function roleLabel(role: UserRole): string {
  return ROLE_LABELS[role] ?? role;
}

// Roles with access to the workshop (platform admins are denied).
export const WORKSHOP_ROLES: readonly UserRole[] = [
  "customer_admin",
  "workshop_manager",
  "office",
  "warehouse",
  "technician",
  "viewer",
];

// Roles a workshop manager gives users in their own company; a customer
// admin can also make workshop managers (COMPANY_USER_ADMINS).
export const TENANT_MANAGED_ROLES: readonly UserRole[] = ["office", "warehouse", "technician", "viewer"];

/** The roles the company's own user administrator may give, or null for
 * someone who is not one (a platform administrator gives any). */
export function companyManagedRoles(role: UserRole | undefined): UserRole[] | null {
  if (role === "customer_admin") return ["workshop_manager", ...TENANT_MANAGED_ROLES];
  if (role === "workshop_manager") return [...TENANT_MANAGED_ROLES];
  return null;
}

/** USE_AI: the AI assistant and conversations. */
export function canUseAiAssistant(role: UserRole): boolean {
  return can(role, "use_ai");
}

/** MANAGE_KNOWLEDGE: listing and uploading documents. */
export function canManageDocuments(role: UserRole): boolean {
  return can(role, "manage_knowledge");
}

/** MANAGE_USERS: the user list. */
export function canManageUsers(role: UserRole | undefined): boolean {
  return can(role, "manage_users");
}

/** VIEW_AUDIT_LOG: the company's audit log (Ändringslogg). */
export function canViewAuditLog(role: UserRole | undefined): boolean {
  return can(role, "view_audit_log");
}

/** MANAGE_FEEDBACK: what users sent with "Rapportera ett problem". */
export function canManageFeedback(role: UserRole | undefined): boolean {
  return can(role, "manage_feedback");
}

/** Works jobs in the field: gets "Mina jobb" rather than the office's list. */
export function worksInTheField(role: UserRole): boolean {
  return can(role, "work_on_jobs") && !can(role, "manage_work_orders");
}

/** WORK_ON_JOBS: has a "Mina jobb" page. The administrator gets it beside
 * the office's list, so one account can do everything. */
export function hasOwnJobs(role: UserRole): boolean {
  return can(role, "work_on_jobs");
}


/**
 * Roles the current user may give a listed user in the user list.
 *
 * Mirrors the backend rules (the backend stays the authority):
 * - a customer admin may assign workshop manager and the roles below;
 * - a workshop manager may assign the roles below workshop manager;
 * - a platform admin may assign platform_admin to users without a tenant,
 *   and the tenant roles to users with one.
 */
export function assignableRoles(
  currentRole: UserRole | undefined,
  listedUserTenantId: string | null,
): UserRole[] {
  const company = companyManagedRoles(currentRole);
  if (company) return company;
  if (listedUserTenantId === null) return ["platform_admin"];
  return ["customer_admin", "workshop_manager", ...TENANT_MANAGED_ROLES];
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
