import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../config/prisma";

/**
 * Sign-in from the Android app (RFC 8252: the system browser, never the app's WebView).
 *
 * 1. The app makes a random verifier, keeps it, and opens
 *    /api/auth/workeasy360/start?app_challenge=BASE64URL(SHA-256(verifier)) in Custom Tabs. The
 *    whole OpenID Connect flow (PKCE, state, nonce, the flow cookie) then runs in that browser,
 *    exactly as on the web.
 * 2. The callback does every check the web callback does and opens the session in the database,
 *    but sets no cookie in the browser. It stores a hand-over here, under a one-time code, and
 *    sends the browser to com.workeasy360.hrms://signed-in?code=<code>, which Android gives to
 *    the app.
 * 3. The app posts the code WITH its verifier from inside its WebView to /app-handoff, which gets
 *    the session cookie. Another app that claims the scheme and catches the code cannot use it:
 *    it does not hold the verifier (the same idea as PKCE, RFC 7636).
 *
 * A hand-over is good once, for two minutes. The session it carries was opened at the callback,
 * so a back-channel logout in between ends it like any other session.
 */
export const APP_SCHEME = "com.workeasy360.hrms";
export const APP_RETURN = `${APP_SCHEME}://signed-in`;
export const HANDOFF_TTL_SECONDS = 120;
/** BASE64URL(SHA-256(...)) is 43 characters; a verifier is 43-128 (as in PKCE). */
export const APP_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
export const APP_VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const idFor = (code: string) => sha256(code).toString("hex");

export function challengeFor(verifier: string): string {
  return sha256(verifier).toString("base64url");
}

export async function createHandoff(input: { appChallenge: string; sessionId: string; userId: string; next: string }): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  const now = Date.now();
  await prisma.workeasy360AppHandoff.create({
    data: { id: idFor(code), ...input, expiresAt: new Date(now + HANDOFF_TTL_SECONDS * 1000) },
  });
  // Best effort: abandoned hand-overs are dropped.
  prisma.workeasy360AppHandoff.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }).catch(() => undefined);
  return code;
}

export interface RedeemedHandoff {
  sessionId: string;
  userId: string;
  next: string;
}

/**
 * Consumes the hand-over (DELETE ... RETURNING: once, even with two requests at the same moment)
 * and returns it only when it is fresh and the verifier matches. A wrong verifier still burns
 * the code, so it cannot be guessed at.
 */
export async function redeemHandoff(code: string, verifier: string): Promise<RedeemedHandoff | null> {
  if (!CODE.test(code) || !APP_VERIFIER.test(verifier)) return null;
  const rows = await prisma.$queryRaw<Array<RedeemedHandoff & { appChallenge: string; expiresAt: Date }>>`
    DELETE FROM "workeasy360_app_handoffs" WHERE "id" = ${idFor(code)}
    RETURNING "appChallenge", "sessionId", "userId", "next", "expiresAt"`;
  const row = rows[0];
  if (!row || row.expiresAt.getTime() <= Date.now()) return null;
  const expected = Buffer.from(row.appChallenge);
  const presented = Buffer.from(challengeFor(verifier));
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null;
  return { sessionId: row.sessionId, userId: row.userId, next: row.next };
}
