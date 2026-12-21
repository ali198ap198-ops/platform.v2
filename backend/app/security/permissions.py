"""Roles and what each role may do.

The backend is the authority; the frontend mirrors ROLE_PERMISSIONS in
frontend/src/roles.ts only to hide what a role cannot use.

Tenant roles, from most to least access:
- customer_admin  Administratör: everything in the company, including users,
                  the audit log and the problem reports.
- workshop_manager Verkmästare: leads the office, store and technicians and
                  adds users below them; no audit log or problem reports.
- office          Kontor: plans and assigns work orders, invoicing, customers
                  and machine cards, goods receipts.
- warehouse       Lagermedarbetare: parts, numbers and locations, goods
                  receipts, transfers, returns and stock counts.
- technician      Tekniker: own and unassigned jobs, time, material, and
                  moving stock (e.g. loading their van).
- viewer          Läsare: reads workshop data.
platform_admin runs the platform and has no tenant; it is denied
workshop data explicitly (see app/workshop/dependencies.py).
"""

from enum import Enum


class UserRole(str, Enum):
    PLATFORM_ADMIN = "platform_admin"
    CUSTOMER_ADMIN = "customer_admin"
    WORKSHOP_MANAGER = "workshop_manager"
    OFFICE = "office"
    WAREHOUSE = "warehouse"
    TECHNICIAN = "technician"
    VIEWER = "viewer"


class Permission(str, Enum):
    MANAGE_TENANTS = "manage_tenants"
    MANAGE_USERS = "manage_users"
    VIEW_DATA = "view_data"
    USE_AI = "use_ai"
    MANAGE_KNOWLEDGE = "manage_knowledge"
    MANAGE_INTEGRATIONS = "manage_integrations"
    # Work on a job: clock, work text, withdrawals and returns.
    WORK_ON_JOBS = "work_on_jobs"
    # Create, plan, assign and reopen work orders; adjust billed hours.
    MANAGE_WORK_ORDERS = "manage_work_orders"
    INVOICE = "invoice"
    # Customers and machine cards.
    MANAGE_REGISTRY = "manage_registry"
    # Parts, their numbers, prices and shelves.
    MANAGE_PARTS = "manage_parts"
    RECEIVE_GOODS = "receive_goods"
    # Move stock between locations, e.g. load a van from the warehouse.
    MOVE_STOCK = "move_stock"
    COUNT_STOCK = "count_stock"
    APPROVE_COUNTS = "approve_counts"
    # The company's audit log, and what its users sent with "Rapportera
    # ett problem": the administrator's, not the workshop manager's.
    VIEW_AUDIT_LOG = "view_audit_log"
    MANAGE_FEEDBACK = "manage_feedback"


ROLE_DESCRIPTIONS = {
    UserRole.PLATFORM_ADMIN: "Plattformsadministratör",
    UserRole.CUSTOMER_ADMIN: "Administratör",
    UserRole.WORKSHOP_MANAGER: "Verkmästare",
    UserRole.OFFICE: "Kontor",
    UserRole.WAREHOUSE: "Lagermedarbetare",
    UserRole.TECHNICIAN: "Tekniker",
    UserRole.VIEWER: "Läsare",
}

# Written out role by role (no set arithmetic): frontend/tests/roles.test.ts
# reads this table to check that the frontend's copy matches it.
ROLE_PERMISSIONS: dict[UserRole, set[Permission]] = {
    UserRole.PLATFORM_ADMIN: set(Permission),

    UserRole.CUSTOMER_ADMIN: {
        Permission.MANAGE_USERS,
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.MANAGE_KNOWLEDGE,
        Permission.MANAGE_INTEGRATIONS,
        Permission.WORK_ON_JOBS,
        Permission.MANAGE_WORK_ORDERS,
        Permission.INVOICE,
        Permission.MANAGE_REGISTRY,
        Permission.MANAGE_PARTS,
        Permission.RECEIVE_GOODS,
        Permission.MOVE_STOCK,
        Permission.COUNT_STOCK,
        Permission.APPROVE_COUNTS,
        Permission.VIEW_AUDIT_LOG,
        Permission.MANAGE_FEEDBACK,
    },

    # Leads the office, the store and the technicians, and adds the
    # company's users below them; no audit log and no problem reports.
    UserRole.WORKSHOP_MANAGER: {
        Permission.MANAGE_USERS,
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.MANAGE_KNOWLEDGE,
        Permission.MANAGE_INTEGRATIONS,
        Permission.WORK_ON_JOBS,
        Permission.MANAGE_WORK_ORDERS,
        Permission.INVOICE,
        Permission.MANAGE_REGISTRY,
        Permission.MANAGE_PARTS,
        Permission.RECEIVE_GOODS,
        Permission.MOVE_STOCK,
        Permission.COUNT_STOCK,
        Permission.APPROVE_COUNTS,
    },

    UserRole.OFFICE: {
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.MANAGE_WORK_ORDERS,
        Permission.INVOICE,
        Permission.MANAGE_REGISTRY,
        Permission.RECEIVE_GOODS,
        Permission.MANAGE_INTEGRATIONS,
    },

    UserRole.WAREHOUSE: {
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.WORK_ON_JOBS,
        Permission.MANAGE_PARTS,
        Permission.RECEIVE_GOODS,
        Permission.MOVE_STOCK,
        Permission.COUNT_STOCK,
    },

    UserRole.TECHNICIAN: {
        Permission.VIEW_DATA,
        Permission.USE_AI,
        Permission.WORK_ON_JOBS,
        Permission.MOVE_STOCK,
    },

    UserRole.VIEWER: {
        Permission.VIEW_DATA,
    },
}

# Roles a workshop manager may give users in their own company.
TENANT_MANAGED_ROLES = {
    UserRole.OFFICE,
    UserRole.WAREHOUSE,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
}

# The company's own user administrators and the roles each may give (and
# change) in their own company. Only a platform administrator makes a
# customer administrator.
COMPANY_USER_ADMINS: dict[UserRole, set[UserRole]] = {
    UserRole.CUSTOMER_ADMIN: TENANT_MANAGED_ROLES | {UserRole.WORKSHOP_MANAGER},
    UserRole.WORKSHOP_MANAGER: set(TENANT_MANAGED_ROLES),
}

# Roles that can be given a job.
ASSIGNABLE_ROLES = {UserRole.TECHNICIAN, UserRole.WAREHOUSE, UserRole.CUSTOMER_ADMIN, UserRole.WORKSHOP_MANAGER}


def has_permission(
    role: UserRole | str,
    permission: Permission,
) -> bool:
    try:
        role = UserRole(role)
    except ValueError:
        return False
    return permission in ROLE_PERMISSIONS.get(role, set())
