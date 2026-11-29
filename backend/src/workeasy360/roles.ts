import type { Prisma } from "@prisma/client";
import { ASSIGNABLE_ROLES, type AssignableRole } from "./roleNames";
import { workeasy360 } from "./settings";

/**
 * The `product_role` claim (ADR-078, platform docs/auto-trial/product-roles.md) mapped onto an
 * HRMS role.
 *
 * - The claim is accepted only as a string matching PRODUCT_ROLE_PATTERN; anything else is
 *   treated as absent.
 * - The generic names WorkEasy360's default policy sends (admin, member, viewer), and HRMS's
 *   own names (hr, manager, employee) if Super Admin's policy names them directly
 *   (product-roles.md section 4), map onto HR, Manager or Employee. HRMS has no read-only
 *   role, so `viewer` is Employee: a person's own records only.
 * - `Admin` is never a result: it stays with the person who created the company.
 *   `organization_roles` is informational and is never read.
 * - Absent or unknown: WORKEASY360_DEFAULT_ROLE; when that is empty too, nothing is added.
 * - Applied once, at a person's first WorkEasy360 sign-in (HR-first: HRMS never creates the
 *   person; HR did). It is ADDED to the roles HR gave the account, never replacing them, and it
 *   is not re-synced at later sign-ins.
 */
export const PRODUCT_ROLE_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

const MAPPING: Readonly<Record<string, AssignableRole>> = Object.freeze({
  admin: "HR",
  member: "Employee",
  viewer: "Employee",
  hr: "HR",
  manager: "Manager",
  employee: "Employee",
});

/** The claim when it is a well-formed product role, else null. */
export function readProductRole(claims: { product_role?: unknown }): string | null {
  const value = claims.product_role;
  return typeof value === "string" && PRODUCT_ROLE_PATTERN.test(value) ? value : null;
}

/** The HRMS role for a product role, or null for an unknown one. Never Admin. */
export function mapProductRole(productRole: string | null): AssignableRole | null {
  if (!productRole || !Object.prototype.hasOwnProperty.call(MAPPING, productRole)) return null;
  return MAPPING[productRole];
}

/** WORKEASY360_DEFAULT_ROLE when it names an assignable role, else null (nothing is added). */
export function defaultRole(): AssignableRole | null {
  const configured = workeasy360.defaultRole;
  return (ASSIGNABLE_ROLES as readonly string[]).includes(configured) ? (configured as AssignableRole) : null;
}

export interface RoleDecision {
  role: AssignableRole;
  source: "product_role" | "default_role";
  /** The claim as received when it was well formed (for the audit record). */
  productRole: string | null;
}

/** What a first sign-in adds, or null when nothing is. */
export function roleForFirstSignIn(claims: { product_role?: unknown }): RoleDecision | null {
  const productRole = readProductRole(claims);
  const mapped = mapProductRole(productRole);
  if (mapped) return { role: mapped, source: "product_role", productRole };
  const fallback = defaultRole();
  return fallback ? { role: fallback, source: "default_role", productRole } : null;
}

/**
 * Adds the decided role to the account inside `tx` (the transaction that records the first
 * sign-in), with its audit record. The role is this company's own system role; a company
 * without it (a hand-deleted role) gets nothing. Returns the role name added, or null.
 */
export async function applyFirstSignInRole(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; userId: string; decision: RoleDecision | null; subject: string },
): Promise<string | null> {
  const { decision } = input;
  if (!decision) return null;
  const role = await tx.role.findFirst({
    where: { organizationId: input.organizationId, name: decision.role, isSystem: true },
    select: { id: true },
  });
  if (!role) return null;
  const added = await tx.userRole.createMany({ data: [{ userId: input.userId, roleId: role.id }], skipDuplicates: true });
  await tx.auditLog.create({
    data: {
      organizationId: input.organizationId,
      actorUserId: input.userId,
      action: "user.workeasy360_role_applied",
      entityType: "User",
      entityId: input.userId,
      after: {
        role: decision.role,
        source: decision.source,
        productRole: decision.productRole,
        subject: input.subject,
        alreadyHeld: added.count === 0,
      },
    },
  });
  return decision.role;
}
