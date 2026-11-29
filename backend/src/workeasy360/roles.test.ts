import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { defaultRole, mapProductRole, PRODUCT_ROLE_PATTERN, readProductRole, roleForFirstSignIn } from "./roles";
import { configurationProblems } from "./settings";

/** The `product_role` claim (ADR-078) onto HRMS roles. No database. */

const saved = process.env.WORKEASY360_DEFAULT_ROLE;
afterEach(() => {
  if (saved === undefined) delete process.env.WORKEASY360_DEFAULT_ROLE;
  else process.env.WORKEASY360_DEFAULT_ROLE = saved;
});

describe("product_role", () => {
  it("maps the platform's generic roles: admin to HR, member and viewer to Employee", () => {
    assert.deepEqual(roleForFirstSignIn({ product_role: "admin" }), { role: "HR", source: "product_role", productRole: "admin" });
    assert.deepEqual(roleForFirstSignIn({ product_role: "member" }), { role: "Employee", source: "product_role", productRole: "member" });
    assert.deepEqual(roleForFirstSignIn({ product_role: "viewer" }), { role: "Employee", source: "product_role", productRole: "viewer" });
  });

  it("accepts HRMS's own role names when Super Admin's policy names them directly", () => {
    assert.equal(mapProductRole("hr"), "HR");
    assert.equal(mapProductRole("manager"), "Manager");
    assert.equal(mapProductRole("employee"), "Employee");
  });

  it("never grants Admin, whatever the claim or organization_roles say", () => {
    delete process.env.WORKEASY360_DEFAULT_ROLE;
    for (const attempt of ["owner", "admin_owner", "super_admin", "superadmin", "Admin", "ADMIN", "root", "platform_admin"]) {
      const decision = roleForFirstSignIn({ product_role: attempt });
      assert.notEqual(decision?.role, "Admin", attempt);
    }
    // "owner" is well formed but unknown: nothing is added (no default set).
    assert.equal(roleForFirstSignIn({ product_role: "owner" }), null);
    // organization_roles is informational only.
    assert.equal(roleForFirstSignIn({ organization_roles: ["owner"] } as { product_role?: unknown }), null);
    // An inherited property name is not a mapping.
    assert.equal(mapProductRole("constructor"), null);
    assert.equal(mapProductRole("__proto__"), null);
  });

  it("accepts the claim only when it matches ^[a-z][a-z0-9_]{1,31}$", () => {
    assert.equal(PRODUCT_ROLE_PATTERN.source, "^[a-z][a-z0-9_]{1,31}$");
    for (const bad of ["", "a", "Admin", "1admin", "_admin", "ad-min", "admin ", "a".repeat(33), 42, null, ["admin"], { role: "admin" }]) {
      assert.equal(readProductRole({ product_role: bad }), null, JSON.stringify(bad));
    }
    assert.equal(readProductRole({ product_role: "a".repeat(32) }), "a".repeat(32));
    assert.equal(readProductRole({ product_role: "billing_manager" }), "billing_manager");
  });

  it("absent or unknown: nothing is added by default (today's behaviour)", () => {
    delete process.env.WORKEASY360_DEFAULT_ROLE;
    assert.equal(roleForFirstSignIn({}), null);
    assert.equal(roleForFirstSignIn({ product_role: "accountant" }), null);
    assert.equal(roleForFirstSignIn({ product_role: "Not Valid" }), null);
  });

  it("absent or unknown: WORKEASY360_DEFAULT_ROLE when it is set, recording the claim it replaced", () => {
    process.env.WORKEASY360_DEFAULT_ROLE = "Employee";
    assert.deepEqual(roleForFirstSignIn({}), { role: "Employee", source: "default_role", productRole: null });
    assert.deepEqual(roleForFirstSignIn({ product_role: "accountant" }), { role: "Employee", source: "default_role", productRole: "accountant" });
    // A known claim wins over the default.
    assert.equal(roleForFirstSignIn({ product_role: "admin" })?.role, "HR");
  });

  it("refuses Admin, or anything else not assignable, as WORKEASY360_DEFAULT_ROLE", () => {
    for (const bad of ["Admin", "admin", "Owner", "employee"]) {
      process.env.WORKEASY360_DEFAULT_ROLE = bad;
      assert.equal(defaultRole(), null, bad);
      assert.ok(configurationProblems().some((p) => p.includes("WORKEASY360_DEFAULT_ROLE")), bad);
    }
    process.env.WORKEASY360_DEFAULT_ROLE = "Manager";
    assert.equal(defaultRole(), "Manager");
    assert.ok(!configurationProblems().some((p) => p.includes("WORKEASY360_DEFAULT_ROLE")));
  });
});
