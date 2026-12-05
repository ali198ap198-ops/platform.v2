// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readFileSync } from "node:fs";

import {
  assignableRoles,
  canChangeRole,
  canManageDocuments,
  canUseAiAssistant,
  jobsPageLabel,
  roleLabel,
  startPageForRole,
  type UserRole,
} from "../src/roles.ts";

const TENANT = "ae0e03c8-4145-4d90-af81-89f20f8dba06";

describe("roleLabel", () => {
  it("names every role in Swedish", () => {
    assert.equal(roleLabel("platform_admin"), "Plattformsadministratör");
    assert.equal(roleLabel("customer_admin"), "Kundadministratör");
    assert.equal(roleLabel("technician"), "Tekniker");
    assert.equal(roleLabel("viewer"), "Läsare");
  });
});

describe("assignableRoles", () => {
  it("lets a customer admin assign only technician and viewer", () => {
    assert.deepEqual(assignableRoles("customer_admin", TENANT), ["technician", "viewer"]);
  });

  it("lets a platform admin assign tenant roles to tenant users", () => {
    assert.deepEqual(assignableRoles("platform_admin", TENANT), [
      "customer_admin",
      "technician",
      "viewer",
    ]);
  });

  it("lets a platform admin assign only platform_admin to users without a tenant", () => {
    assert.deepEqual(assignableRoles("platform_admin", null), ["platform_admin"]);
  });
});

describe("canChangeRole", () => {
  it("shows a customer admin as text to another customer admin (the reported bug)", () => {
    // Before the fix the select had no customer_admin option and showed "Tekniker".
    assert.equal(canChangeRole("customer_admin", "customer_admin", TENANT), false);
  });

  it("keeps the select for technicians and viewers seen by a customer admin", () => {
    for (const role of ["technician", "viewer"] as UserRole[]) {
      assert.equal(canChangeRole("customer_admin", role, TENANT), true);
    }
  });

  it("keeps the select for every tenant role seen by a platform admin", () => {
    for (const role of ["customer_admin", "technician", "viewer"] as UserRole[]) {
      assert.equal(canChangeRole("platform_admin", role, TENANT), true);
    }
    assert.equal(canChangeRole("platform_admin", "platform_admin", null), true);
  });

  it("never offers a select whose options miss the user's current role", () => {
    const roles: UserRole[] = ["platform_admin", "customer_admin", "technician", "viewer"];
    for (const current of ["platform_admin", "customer_admin"] as UserRole[]) {
      for (const listed of roles) {
        for (const tenant of [TENANT, null]) {
          if (canChangeRole(current, listed, tenant)) {
            assert.ok(assignableRoles(current, tenant).includes(listed));
          }
        }
      }
    }
  });
});

describe("startPageForRole", () => {
  it("starts the workshop roles on the work orders", () => {
    for (const role of ["customer_admin", "technician", "viewer"] as UserRole[]) {
      assert.equal(startPageForRole(role), "jobs");
    }
  });

  it("calls the page Mina jobb for a technician and Arbetsordrar for the office", () => {
    assert.equal(jobsPageLabel("technician"), "Mina jobb");
    assert.equal(jobsPageLabel("customer_admin"), "Arbetsordrar");
    assert.equal(jobsPageLabel("viewer"), "Arbetsordrar");
  });

  it("keeps the AI assistant as start page for a platform admin", () => {
    assert.equal(startPageForRole("platform_admin"), "chat");
  });
});

const ALL_ROLES: UserRole[] = ["platform_admin", "customer_admin", "technician", "viewer"];

describe("menu permissions", () => {
  it("shows the AI assistant to every role except viewers", () => {
    assert.deepEqual(
      ALL_ROLES.filter(canUseAiAssistant),
      ["platform_admin", "customer_admin", "technician"],
    );
  });

  it("shows documents only to administrators", () => {
    assert.deepEqual(ALL_ROLES.filter(canManageDocuments), ["platform_admin", "customer_admin"]);
  });

  // Guards against the frontend copy drifting from the backend rules.
  it("matches ROLE_PERMISSIONS in backend/app/security/permissions.py", () => {
    const source = readFileSync(
      new URL("../../backend/app/security/permissions.py", import.meta.url),
      "utf8",
    );
    const table = source.slice(source.indexOf("ROLE_PERMISSIONS = {"));
    // Each entry is "UserRole.X: set(Permission)" or "UserRole.X: { ... }".
    const permissions = new Map<string, string>();
    for (const match of table.matchAll(/UserRole\.(\w+):\s*(set\(Permission\)|\{[^}]*\})/g)) {
      permissions.set(match[1].toLowerCase(), match[2]);
    }
    const hasPermission = (role: UserRole, permission: string): boolean => {
      const entry = permissions.get(role);
      assert.ok(entry !== undefined, `role ${role} not found in ROLE_PERMISSIONS`);
      return entry === "set(Permission)" || new RegExp(`Permission\\.${permission}\\b`).test(entry);
    };

    // The parsing itself reads the real rules.
    assert.equal(permissions.size, 4);
    assert.equal(hasPermission("platform_admin", "MANAGE_TENANTS"), true);
    assert.equal(hasPermission("technician", "REGISTER_WITHDRAWALS"), true);
    assert.equal(hasPermission("viewer", "VIEW_DATA"), true);
    assert.equal(hasPermission("viewer", "MANAGE_WORKSHOP"), false);

    for (const role of ALL_ROLES) {
      assert.equal(canUseAiAssistant(role), hasPermission(role, "USE_AI"), `${role} USE_AI`);
      assert.equal(canManageDocuments(role), hasPermission(role, "MANAGE_KNOWLEDGE"), `${role} MANAGE_KNOWLEDGE`);
    }
  });
});
