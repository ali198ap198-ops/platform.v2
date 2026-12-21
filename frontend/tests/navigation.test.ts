// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  OFFICE_PATHS,
  PATHS,
  PYRAMID_SECTIONS,
  WAREHOUSE_TABS,
  activeItem,
  bottomNavigation,
  jobPath,
  mayOpenOfficeView,
  myJobPath,
  navigationFor,
  pyramidPath,
  pyramidSection,
  startPath,
  warehousePath,
  warehouseTab,
} from "../src/app/navigation.ts";
import { ROLE_PERMISSIONS, type UserRole } from "../src/shared/roles.ts";

const ALL_ROLES = Object.keys(ROLE_PERMISSIONS) as UserRole[];
const labels = (role: UserRole) => navigationFor(role).map((item) => item.label);

describe("navigationFor", () => {
  it("gives each role only the pages it may use", () => {
    assert.deepEqual(labels("technician"), ["Mina jobb", "Lager", "AI-assistent"]);
    assert.deepEqual(labels("warehouse"), ["Lager", "Mina jobb", "Lägg upp lagret", "AI-assistent"]);
    assert.deepEqual(labels("office"), ["Arbetsordrar", "Lager", "Lägg upp lagret", "AI-assistent"]);
    assert.deepEqual(labels("viewer"), ["Arbetsordrar", "Lager"]);
    // The administrator has everything: the office's list and "Mina jobb".
    assert.deepEqual(labels("customer_admin"), ["Arbetsordrar", "Mina jobb", "Lager", "Lägg upp lagret", "AI-assistent", "Dokumentation", "Användare", "Ändringslogg", "Rapporterade problem"]);
    // The workshop manager leads everything but sees no audit log or problem reports.
    assert.deepEqual(labels("workshop_manager"), ["Arbetsordrar", "Mina jobb", "Lager", "Lägg upp lagret", "AI-assistent", "Dokumentation", "Användare"]);
    // No workshop data for a platform administrator.
    assert.deepEqual(labels("platform_admin"), ["AI-assistent", "Dokumentation", "Användare", "Ändringslogg", "Rapporterade problem"]);
  });

  it("starts every workshop role on its work orders and a platform administrator on the AI", () => {
    for (const role of ALL_ROLES) {
      const expected = role === "platform_admin" ? PATHS.chat : role === "technician" ? PATHS.myJobs : role === "warehouse" ? PATHS.warehouse : PATHS.workOrders;
      assert.equal(startPath(role), expected, role);
    }
  });

  it("finds the menu item of an address, also for the office's other tabs", () => {
    const office = navigationFor("office");
    assert.equal(activeItem(office, "/arbetsordrar/abc")?.key, "jobs");
    assert.equal(activeItem(office, "/pyramid/korningar")?.key, "jobs");
    assert.equal(activeItem(office, "/kunder")?.key, "jobs");
    assert.equal(activeItem(office, "/maskiner")?.key, "jobs");
    assert.equal(activeItem(office, "/lager/artiklar")?.key, "warehouse");
    const admin = navigationFor("customer_admin");
    assert.equal(activeItem(admin, "/arbetsordrar/abc")?.key, "jobs");
    assert.equal(activeItem(admin, "/jobb/abc")?.key, "myJobs");
    // A prefix of another word is not the same page.
    assert.equal(activeItem(office, "/lagerlista"), undefined);
    assert.equal(activeItem(office, "/okand"), undefined);
  });
});

describe("bottomNavigation", () => {
  it("shows every page when four or fewer fit", () => {
    const tech = navigationFor("technician");
    assert.deepEqual(bottomNavigation(tech), { tabs: tech, more: false });
  });

  it("keeps three pages and a Mer tab when the admin has more", () => {
    const admin = navigationFor("customer_admin");
    assert.ok(admin.length > 4);
    const bottom = bottomNavigation(admin);
    assert.equal(bottom.more, true);
    assert.deepEqual(bottom.tabs, admin.slice(0, 3));
  });
});

describe("addresses", () => {
  it("opens a job where the role works on it", () => {
    assert.equal(jobPath("technician", "j 1"), "/jobb/j%201");
    assert.equal(jobPath("office", "j1"), "/arbetsordrar/j1");
    assert.equal(jobPath("customer_admin", "j1"), "/arbetsordrar/j1");
    assert.equal(myJobPath("j 1"), "/jobb/j%201");
  });

  it("lets only the office roles open the office's tabs", () => {
    assert.equal(mayOpenOfficeView("technician", "orders"), false);
    assert.equal(mayOpenOfficeView("platform_admin", "orders"), false);
    assert.equal(mayOpenOfficeView("viewer", "orders"), true);
    assert.equal(mayOpenOfficeView("viewer", "new"), false);
    assert.equal(mayOpenOfficeView("viewer", "pyramid"), false);
    assert.equal(mayOpenOfficeView("office", "pyramid"), true);
    assert.equal(mayOpenOfficeView("office", "new"), true);
    assert.deepEqual(Object.values(OFFICE_PATHS), ["/arbetsordrar", "/schema", "/arbetsordrar/ny", "/kunder", "/maskiner", "/foretaget", "/pyramid"]);
  });

  it("gives every warehouse tab and Pyramid section an address that leads back to it", () => {
    for (const tab of WAREHOUSE_TABS) {
      const slug = warehousePath(tab).split("/")[2];
      assert.equal(warehouseTab(slug), tab);
    }
    assert.equal(warehousePath("overview"), "/lager");
    assert.equal(warehousePath("stock-counts"), "/lager/inventering");
    assert.equal(warehouseTab("finns-inte"), null);
    for (const section of PYRAMID_SECTIONS) {
      assert.equal(pyramidSection(pyramidPath(section).split("/")[2]), section);
    }
    assert.equal(pyramidPath("runs"), "/pyramid/korningar");
    assert.equal(pyramidSection("x"), null);
  });
});
