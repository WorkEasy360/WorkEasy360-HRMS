/**
 * The HRMS system roles a WorkEasy360 sign-in may add (see roles.ts). `Admin` is not one of
 * them: it belongs to the person who created the company, and no claim ever grants it.
 */
export const ASSIGNABLE_ROLES = ["HR", "Manager", "Employee"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];
