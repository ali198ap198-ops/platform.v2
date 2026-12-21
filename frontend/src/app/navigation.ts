// Where everything is: the app's addresses, the menu for each role and the
// page a role starts on. Pure, so tests/navigation.test.ts can check it.

import { WORKSHOP_ROLES, can, canManageDocuments, canManageFeedback, canManageUsers, canUseAiAssistant, canViewAuditLog, hasOwnJobs, worksInTheField, type UserRole } from "../shared/roles.ts";

export const PATHS = {
  myJobs: "/jobb",
  workOrders: "/arbetsordrar",
  newWorkOrder: "/arbetsordrar/ny",
  // The technicians' week.
  schedule: "/schema",
  registry: "/kunder",
  machines: "/maskiner",
  company: "/foretaget",
  // The old address of the prices, now part of "Företaget".
  prices: "/priser",
  pyramid: "/pyramid",
  warehouse: "/lager",
  // Lägg upp lagret: the company's own lists read in from a file.
  setup: "/lagg-upp",
  chat: "/ai",
  documents: "/dokumentation",
  users: "/anvandare",
  audit: "/andringslogg",
  feedback: "/feedback",
} as const;

export type NavKey = "jobs" | "myJobs" | "warehouse" | "setup" | "chat" | "documents" | "users" | "audit" | "feedback";

export type NavItem = {
  key: NavKey;
  label: string;
  path: string;
  // Other addresses that belong to the same menu item.
  also?: readonly string[];
};

/** The address of one job: the technician's or the office's. */
export function jobPath(role: UserRole, jobId: string): string {
  return `${worksInTheField(role) ? PATHS.myJobs : PATHS.workOrders}/${encodeURIComponent(jobId)}`;
}

/** The address of one customer's page: their machines and jobs. */
export function customerPath(customerId: string): string {
  return `${PATHS.registry}/${encodeURIComponent(customerId)}`;
}

/** The address of one job on "Mina jobb", for every role that has the page. */
export function myJobPath(jobId: string): string {
  return `${PATHS.myJobs}/${encodeURIComponent(jobId)}`;
}

/** Whether the role may read in its own lists: articles (stock) or
 * customers and machines (office). */
export function maySetUp(role: UserRole): boolean {
  return WORKSHOP_ROLES.includes(role) && (can(role, "manage_parts") || can(role, "manage_registry"));
}

/** The menu: only pages the role may use, since the others answer 403.
 * Workshop data is tenant data, so a platform administrator gets none of
 * it. */
export function navigationFor(role: UserRole): NavItem[] {
  const items: NavItem[] = [];
  if (WORKSHOP_ROLES.includes(role)) {
    items.push(
      worksInTheField(role)
        ? { key: "jobs", label: "Mina jobb", path: PATHS.myJobs }
        : { key: "jobs", label: "Arbetsordrar", path: PATHS.workOrders, also: [PATHS.schedule, PATHS.registry, PATHS.machines, PATHS.company, PATHS.prices, PATHS.pyramid] },
    );
    // An office role that also works on jobs (the administrator) has both
    // lists, so one account can see and do everything.
    if (!worksInTheField(role) && hasOwnJobs(role)) items.push({ key: "myJobs", label: "Mina jobb", path: PATHS.myJobs });
    // The warehouse starts in the warehouse; its job list comes second.
    if (role === "warehouse") items.unshift({ key: "warehouse", label: "Lager", path: PATHS.warehouse });
    else items.push({ key: "warehouse", label: "Lager", path: PATHS.warehouse });
    if (maySetUp(role)) items.push({ key: "setup", label: "Lägg upp lagret", path: PATHS.setup });
  }
  // The demo build answers the workshop API in the browser, the business
  // assistant included (rule-based, src/demo/assistant.ts); the document
  // chat and the documentation need the real server.
  const demo = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_DEMO === "1";
  if ((!demo || WORKSHOP_ROLES.includes(role)) && canUseAiAssistant(role)) items.push({ key: "chat", label: "AI-assistent", path: PATHS.chat });
  if (!demo && canManageDocuments(role)) items.push({ key: "documents", label: "Dokumentation", path: PATHS.documents });
  if (canManageUsers(role)) items.push({ key: "users", label: "Användare", path: PATHS.users });
  if (canViewAuditLog(role)) items.push({ key: "audit", label: "Ändringslogg", path: PATHS.audit });
  // What users sent with "Rapportera ett problem".
  if (canManageFeedback(role)) items.push({ key: "feedback", label: "Rapporterade problem", path: PATHS.feedback });
  return items;
}

/** The menu item an address belongs to. */
export function activeItem(items: NavItem[], pathname: string): NavItem | undefined {
  const within = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  return items.find((item) => within(item.path) || (item.also ?? []).some(within));
}

/** Where a user lands after signing in: the work orders for the workshop
 * roles, the AI assistant for a platform administrator. */
// The tab bar at the bottom of a phone has room for four tabs. With more
// pages, the first three stay and the fourth tab opens the full menu.
export const BOTTOM_TABS = 4;

export function bottomNavigation(items: NavItem[]): { tabs: NavItem[]; more: boolean } {
  if (items.length <= BOTTOM_TABS) return { tabs: items, more: false };
  return { tabs: items.slice(0, BOTTOM_TABS - 1), more: true };
}

export function startPath(role: UserRole): string {
  return navigationFor(role)[0]?.path ?? PATHS.chat;
}

// The office's tabs.
export type OfficeView = "orders" | "schedule" | "new" | "registry" | "machines" | "company" | "pyramid";

export const OFFICE_PATHS: Record<OfficeView, string> = {
  orders: PATHS.workOrders,
  schedule: PATHS.schedule,
  new: PATHS.newWorkOrder,
  registry: PATHS.registry,
  machines: PATHS.machines,
  company: PATHS.company,
  pyramid: PATHS.pyramid,
};

/** Whether the role may open an office tab (the backend still decides what
 * can be changed there). */
export function mayOpenOfficeView(role: UserRole, view: OfficeView): boolean {
  if (!WORKSHOP_ROLES.includes(role) || worksInTheField(role)) return false;
  if (view === "new") return can(role, "manage_work_orders");
  if (view === "pyramid") return can(role, "manage_integrations");
  return true;
}

// The warehouse tabs, and their addresses under /lager.
export const WAREHOUSE_TABS = [
  "overview",
  "withdrawals",
  "work-orders",
  "parts",
  "receipts",
  "purchasing",
  "refill",
  "transfers",
  "locations",
  "stock-counts",
  "reconciliations",
] as const;
export type WarehouseTab = (typeof WAREHOUSE_TABS)[number];

const WAREHOUSE_SLUGS: Record<WarehouseTab, string> = {
  overview: "",
  withdrawals: "uttag",
  "work-orders": "arbetsordrar",
  parts: "artiklar",
  receipts: "inleverans",
  purchasing: "inkop",
  refill: "pafyllning",
  transfers: "flytt",
  locations: "platser",
  "stock-counts": "inventering",
  reconciliations: "avstamning",
};

export function warehousePath(tab: WarehouseTab): string {
  const slug = WAREHOUSE_SLUGS[tab];
  return slug ? `${PATHS.warehouse}/${slug}` : PATHS.warehouse;
}

/** The tab of /lager/<slug>; null for an address that is no tab. */
export function warehouseTab(slug: string | undefined): WarehouseTab | null {
  if (!slug) return "overview";
  return WAREHOUSE_TABS.find((tab) => WAREHOUSE_SLUGS[tab] === slug) ?? null;
}

// The Pyramid tab's sections, under /pyramid.
export const PYRAMID_SECTIONS = ["export", "import", "runs", "settings"] as const;
export type PyramidSection = (typeof PYRAMID_SECTIONS)[number];

const PYRAMID_SLUGS: Record<PyramidSection, string> = {
  export: "",
  import: "importera",
  runs: "korningar",
  settings: "installningar",
};

export function pyramidPath(section: PyramidSection): string {
  const slug = PYRAMID_SLUGS[section];
  return slug ? `${PATHS.pyramid}/${slug}` : PATHS.pyramid;
}

export function pyramidSection(slug: string | undefined): PyramidSection | null {
  if (!slug) return "export";
  return PYRAMID_SECTIONS.find((section) => PYRAMID_SLUGS[section] === slug) ?? null;
}
