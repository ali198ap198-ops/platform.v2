// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readFileSync } from "node:fs";

import {
  ROLE_PERMISSIONS,
  assignableRoles,
  can,
  canChangeRole,
  canManageDocuments,
  canManageFeedback,
  canManageUsers,
  canViewAuditLog,
  canUseAiAssistant,
  hasOwnJobs,
  roleLabel,
  type Permission,
  type UserRole,
} from "../src/shared/roles.ts";

const TENANT = "ae0e03c8-4145-4d90-af81-89f20f8dba06";
const ALL_ROLES = Object.keys(ROLE_PERMISSIONS) as UserRole[];

describe("roleLabel", () => {
  it("names every role in Swedish", () => {
    assert.deepEqual(ALL_ROLES.map(roleLabel), [
      "Plattformsadministratör",
      "Administratör",
      "Verkmästare",
      "Kontor",
      "Lagermedarbetare",
      "Tekniker",
      "Läsare",
    ]);
  });
});

describe("assignableRoles", () => {
  it("lets a customer admin assign the roles below customer admin", () => {
    assert.deepEqual(assignableRoles("customer_admin", TENANT), [
      "workshop_manager",
      "office",
      "warehouse",
      "technician",
      "viewer",
    ]);
  });

  it("lets a workshop manager assign only the roles below workshop manager", () => {
    assert.deepEqual(assignableRoles("workshop_manager", TENANT), ["office", "warehouse", "technician", "viewer"]);
    assert.equal(canChangeRole("workshop_manager", "workshop_manager", TENANT), false);
    assert.equal(canChangeRole("workshop_manager", "customer_admin", TENANT), false);
  });

  it("lets a platform admin assign every tenant role to tenant users", () => {
    assert.deepEqual(assignableRoles("platform_admin", TENANT), [
      "customer_admin",
      "workshop_manager",
      "office",
      "warehouse",
      "technician",
      "viewer",
    ]);
  });

  it("lets a platform admin assign only platform_admin to users without a tenant", () => {
    assert.deepEqual(assignableRoles("platform_admin", null), ["platform_admin"]);
  });
});

describe("canChangeRole", () => {
  it("shows a customer admin as text to another customer admin", () => {
    assert.equal(canChangeRole("customer_admin", "customer_admin", TENANT), false);
  });

  it("never offers a select whose options miss the user's current role", () => {
    for (const current of ["platform_admin", "customer_admin", "workshop_manager"] as UserRole[]) {
      for (const listed of ALL_ROLES) {
        for (const tenant of [TENANT, null]) {
          if (canChangeRole(current, listed, tenant)) {
            assert.ok(assignableRoles(current, tenant).includes(listed));
          }
        }
      }
    }
  });
});

describe("hasOwnJobs", () => {
  it("gives Mina jobb to every role that works on jobs, the administrator too", () => {
    assert.equal(hasOwnJobs("technician"), true);
    assert.equal(hasOwnJobs("warehouse"), true);
    assert.equal(hasOwnJobs("customer_admin"), true);
    assert.equal(hasOwnJobs("office"), false);
    assert.equal(hasOwnJobs("viewer"), false);
  });
});

describe("permissions", () => {
  it("shows users only to administrators and workshop managers", () => {
    assert.deepEqual(ALL_ROLES.filter(canManageUsers), ["platform_admin", "customer_admin", "workshop_manager"]);
  });

  it("keeps the audit log and the problem reports from the workshop manager", () => {
    assert.deepEqual(ALL_ROLES.filter(canViewAuditLog), ["platform_admin", "customer_admin"]);
    assert.deepEqual(ALL_ROLES.filter(canManageFeedback), ["platform_admin", "customer_admin"]);
  });

  it("knows nothing about an unknown role", () => {
    assert.equal(can(undefined, "view_data"), false);
    assert.equal(can("superuser" as UserRole, "view_data"), false);
  });

  // Guards against the frontend copy drifting from the backend rules.
  it("matches ROLE_PERMISSIONS in backend/app/security/permissions.py", () => {
    const source = readFileSync(
      new URL("../../backend/app/security/permissions.py", import.meta.url),
      "utf8",
    );
    const enumBody = source.slice(source.indexOf("class Permission"), source.indexOf("ROLE_DESCRIPTIONS"));
    const backendPermissions = [...enumBody.matchAll(/^\s+\w+ = "(\w+)"/gm)].map((m) => m[1] ?? "");
    const table = source.slice(source.indexOf("ROLE_PERMISSIONS: dict"));
    const backend = new Map<string, Set<string>>();
    for (const match of table.matchAll(/UserRole\.(\w+):\s*(set\(Permission\)|\{[^}]*\})/g)) {
      const role = (match[1] ?? "").toLowerCase();
      const entry = match[2] ?? "";
      backend.set(
        role,
        new Set(
          entry === "set(Permission)"
            ? backendPermissions
            : [...entry.matchAll(/Permission\.(\w+)/g)].map((m) => (m[1] ?? "").toLowerCase()),
        ),
      );
    }

    assert.deepEqual([...backend.keys()].sort(), [...ALL_ROLES].sort());
    assert.ok(backendPermissions.length >= 14);
    for (const role of ALL_ROLES) {
      assert.deepEqual(
        [...ROLE_PERMISSIONS[role]].sort(),
        [...(backend.get(role) as Set<string>)].sort(),
        `permissions of ${role}`,
      );
    }
    for (const role of ALL_ROLES) {
      assert.equal(canUseAiAssistant(role), backend.get(role)?.has("use_ai" as Permission));
      assert.equal(canManageDocuments(role), backend.get(role)?.has("manage_knowledge"));
    }
  });
});
