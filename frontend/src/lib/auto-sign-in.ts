import { workeasy360SignInUrl } from "./api";

/**
 * Opening HRMS directly (platform integration guide section 6b, docs/universal-sso/one-login.md):
 * when HRMS is SSO-only, a page visit with no session goes straight to the WorkEasy360 sign-in
 * start, which completes silently while the person is signed in to WorkEasy360. Never:
 *
 * - on the sign-in page (it lives outside the (app) layout, so it never calls this);
 * - after a sign-out of HRMS in this browser: SIGNED_OUT_COOKIE, a browser-session cookie set by
 *   both sign-outs and cleared by the next sign-in (here and by the callback, server-side);
 * - within 60 s of an automatic start that left no session: AUTO_START_COOKIE (the loop guard,
 *   per browser, as EasyBook and Easy Help Desk do).
 *
 * Both are host-only (no Domain), SameSite=Lax and Secure over https. They are not httpOnly
 * because this page reads them; they hold no secret ("1"). The names must match the
 * backend's (backend/src/workeasy360/routes.ts), which clears them after a sign-in.
 */
export const SIGNED_OUT_COOKIE = "hrms_w360_signed_out";
export const AUTO_START_COOKIE = "hrms_w360_auto";
export const LOOP_GUARD_SECONDS = 60;

function hasCookie(name: string): boolean {
  return document.cookie.split(";").some((part) => part.trim().startsWith(`${name}=`));
}

function writeCookie(name: string, attributes: string): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=1; Path=/; SameSite=Lax${secure}${attributes}`;
}

/** Both sign-outs: no automatic sign-in until the person signs in again. */
export function markSignedOut(): void {
  writeCookie(SIGNED_OUT_COOKIE, "");
}

/** A sign-in completed: automatic starts are allowed again. */
export function clearAutoSignInMarkers(): void {
  for (const name of [SIGNED_OUT_COOKIE, AUTO_START_COOKIE]) {
    if (hasCookie(name)) document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
  }
}

/** Whether a page visit with no session may start a WorkEasy360 sign-in by itself. */
export function mayStartAutomatically(config: { passwordSignIn?: boolean; workeasy360?: { enabled: boolean } } | null): boolean {
  if (!config?.workeasy360?.enabled) return false;
  // Not SSO-only: unchanged; the sign-in page offers both ways in (guide section 6b, rule 6).
  if (config.passwordSignIn !== false) return false;
  return !hasCookie(SIGNED_OUT_COOKIE) && !hasCookie(AUTO_START_COOKIE);
}

/**
 * Starts the sign-in for `next` (validated again by the server), arming the loop guard first.
 * `start` is how: a navigation on the web, the system browser in the app (workeasy360-app.ts).
 */
export function startAutomatically(next: string, start: (next: string) => void = (n) => window.location.assign(workeasy360SignInUrl(n))): void {
  writeCookie(AUTO_START_COOKIE, `; Max-Age=${LOOP_GUARD_SECONDS}`);
  start(next);
}
