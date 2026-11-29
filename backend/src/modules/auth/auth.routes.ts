import bcrypt from "bcryptjs";
import { NextFunction, Request, Response, Router } from "express";
import { generateSecret as generateTotpSecret, generateURI as generateTotpURI, verify as verifyTotp } from "otplib";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { openSession } from "../../auth/sessions";
import { clearSessionCookie, readSessionCookie, setSessionCookie, wantsCookieSession } from "../../auth/sessionCookie";
import { requireAuth } from "../../middleware/auth";
import { HttpError } from "../../utils/HttpError";
import { enforceDueExit } from "../../utils/employeeExit";
import { loadUserContext } from "../../utils/loadUserContext";
import { signAccessToken, signMfaToken, verifyAccessToken, verifyMfaToken } from "../../utils/jwt";
import { createOrganizationWithAdmin } from "../../utils/organizationSetup";
import { issueRefreshToken, revokeAllForUser, revokeFamily, revokeRefreshToken, rotateRefreshToken } from "../../utils/refreshTokens";
import { workeasy360 } from "../../workeasy360/settings";
import { isEmailEnabled } from "../../utils/mailer";
import { sendPasswordResetEmail } from "../../utils/notifications";
import { consumePasswordToken, createPasswordToken, findValidPasswordToken, RESET_TTL_MS } from "../../utils/passwordTokens";

const router = Router();

export const BCRYPT_COST = 12;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
// Compared against when the account doesn't exist, so response time doesn't reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync("workeasy-timing-equaliser", BCRYPT_COST);
const INVALID_CREDENTIALS = "Incorrect email or password.";
const BAD_CODE = "That code didn't match. Check your authenticator app and try again.";

export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128, "Use at most 128 characters")
  .regex(/[A-Za-z]/, "Include at least one letter")
  .regex(/[0-9]/, "Include at least one number");

const totpCode = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");

type SignInCandidate = { lockedUntil: Date | null; disabledAt: Date | null; employee?: { status: string } | null };

function assertCanSignIn(user: SignInCandidate) {
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
    throw new HttpError(429, `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
  }
  // HRMS access revoked for this organization (e.g. a recorded exit). The
  // shared WorkEasy360 identity is unaffected.
  if (user.disabledAt || user.employee?.status === "EXITED") {
    throw new HttpError(403, "This account has been deactivated. Contact your HR team.");
  }
}

async function recordFailedAttempt(userId: string) {
  const user = await prisma.user.update({ where: { id: userId }, data: { failedLoginCount: { increment: 1 } } });
  if (user.failedLoginCount >= MAX_FAILED_ATTEMPTS) {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCKOUT_MS) },
    });
  }
}

async function clearFailedAttempts(userId: string) {
  await prisma.user.update({ where: { id: userId }, data: { failedLoginCount: 0, lockedUntil: null } });
}

/** Opens a password session for a fully authenticated user and issues its access + refresh tokens. */
async function issueSession(userId: string) {
  const { user, roles, permissions, employeeId } = await loadUserContext(userId);
  const fam = await openSession(user.id, user.organizationId, { method: "PASSWORD" });
  const accessToken = signAccessToken({ sub: user.id, organizationId: user.organizationId, employeeId, roles, permissions, fam });
  const refreshToken = await issueRefreshToken(user.id, fam);
  return { accessToken, refreshToken };
}

/**
 * With WORKEASY360_SSO_ONLY=true, WorkEasy360 is the only way in: password sign-in,
 * registration, resets and password changes are refused. Off (the default), they work as
 * before, so existing customers are never locked out.
 */
function passwordSignInAllowed(_req: Request, res: Response, next: NextFunction) {
  if (workeasy360.ssoOnly) {
    return res.status(403).json({
      error: "Password sign-in is turned off. Sign in with WorkEasy360.",
      code: "PASSWORD_SIGN_IN_DISABLED",
    });
  }
  next();
}

/** An account created by a WorkEasy360 sign-in has no password: it can never match one. */
function comparePassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) return bcrypt.compare(password, DUMMY_HASH).then(() => false);
  return bcrypt.compare(password, hash);
}

const NO_PASSWORD =
  "Your account signs in with WorkEasy360 and has no HRMS password. Manage your password and two-step verification in WorkEasy360.";

/** Accepts a TOTP code at most once: codes from an already-used time step are rejected. */
async function verifyTotpOnce(user: { id: string; totpSecret: string | null; lastTotpStep: number | null }, token: string) {
  if (!user.totpSecret) return false;
  const result = await verifyTotp({
    secret: user.totpSecret,
    token,
    epochTolerance: 30,
    ...(user.lastTotpStep != null ? { afterTimeStep: user.lastTotpStep } : {}),
  });
  if (!result.valid) return false;
  // "epoch" is the start (in seconds) of the 30s period the code matched.
  const timeStep = "timeStep" in result && typeof result.timeStep === "number" ? result.timeStep : Math.floor(Number((result as { epoch?: number }).epoch) / 30);
  await prisma.user.update({ where: { id: user.id }, data: { lastTotpStep: timeStep } });
  return true;
}

const registerSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  organizationSlug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9-]+$/, "Use lowercase letters, numbers and hyphens only"),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(254),
  password: passwordSchema,
});

// Registers a new organization plus its first Admin user/employee in one transaction.
// Set ALLOW_PUBLIC_REGISTRATION=false once your organization exists, so nobody else can create one.
const registrationOpen = () => process.env.ALLOW_PUBLIC_REGISTRATION !== "false";

router.post("/register", passwordSignInAllowed, async (req, res) => {
  if (!registrationOpen()) {
    return res.status(403).json({ error: "New organizations can't be created here. Ask your administrator for an account." });
  }
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { organizationName, organizationSlug, firstName, lastName, email, password } = parsed.data;

  const existingSlug = await prisma.organization.findUnique({ where: { slug: organizationSlug } });
  if (existingSlug) {
    return res.status(409).json({ error: "That organization ID is already taken. Try another." });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

  const result = await prisma.$transaction((tx) =>
    createOrganizationWithAdmin(tx, { organizationName, organizationSlug, firstName, lastName, email, passwordHash }),
  );

  const { accessToken, refreshToken } = await issueSession(result.user.id);

  return res.status(201).json({
    accessToken,
    refreshToken,
    organization: { id: result.organization.id, name: result.organization.name, slug: result.organization.slug },
  });
});

const loginSchema = z.object({
  // Optional: most people sign in with email and password alone. The
  // organization ID is only needed when one email belongs to more than one
  // organization and the password fits more than one of those accounts.
  organizationSlug: z.string().trim().toLowerCase().max(48).optional().transform((v) => v || undefined),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

/** At most this many same-email accounts are tried, which bounds bcrypt work per request. */
const MAX_LOGIN_CANDIDATES = 5;

router.post("/login", passwordSignInAllowed, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { organizationSlug, email, password } = parsed.data;

  // One read: the account in the named organization, or every account with this email.
  const candidates = await prisma.user.findMany({
    where: { email, ...(organizationSlug ? { organization: { slug: organizationSlug } } : {}) },
    include: { employee: { select: { status: true } } },
    orderBy: { createdAt: "asc" },
    take: MAX_LOGIN_CANDIDATES,
  });

  // Always run bcrypt at least once so unknown accounts take as long as wrong passwords.
  if (candidates.length === 0) await bcrypt.compare(password, DUMMY_HASH);
  const checks = await Promise.all(candidates.map((c) => comparePassword(password, c.passwordHash)));

  let user: (typeof candidates)[number] | undefined;
  let passwordOk = false;
  if (candidates.length === 1) {
    user = candidates[0];
    passwordOk = checks[0];
  } else if (candidates.length > 1) {
    const matches = candidates.filter((_, i) => checks[i]);
    // The password fits several organizations' accounts: only the organization ID can tell them apart.
    if (matches.length > 1) {
      return res.status(409).json({
        error: "This email is used in more than one organization. Enter your Organization ID to continue.",
        organizationRequired: true,
      });
    }
    // No match is a plain wrong password; nothing is recorded against any one account.
    if (matches.length === 0) return res.status(401).json({ error: INVALID_CREDENTIALS });
    user = matches[0];
    passwordOk = true;
  }

  if (!user) {
    return res.status(401).json({ error: INVALID_CREDENTIALS });
  }
  // An exit whose effective date has arrived takes effect now (Employees 2.4.2).
  if (await enforceDueExit(user.id)) {
    return res.status(403).json({ error: "This account has been deactivated. Contact your HR team." });
  }
  assertCanSignIn(user);
  if (!passwordOk) {
    await recordFailedAttempt(user.id);
    return res.status(401).json({ error: INVALID_CREDENTIALS });
  }

  if (user.totpEnabled) {
    return res.json({ mfaRequired: true, mfaToken: signMfaToken(user.id) });
  }

  if (user.failedLoginCount || user.lockedUntil) await clearFailedAttempts(user.id);
  return res.json(await issueSession(user.id));
});

// Rotates the refresh token: the old one stops working and a new one is returned.
//
// Two ways to present it: in the JSON body (password sign-in; the app keeps it), or - for a
// WorkEasy360 sign-in - in the httpOnly session cookie, with the "X-HRMS-Session: cookie"
// header. A cookie session gets its new refresh token as a new cookie and only the access
// token in the body; the page keeps that in memory.
router.post("/refresh", async (req, res) => {
  const { refreshToken: bodyToken } = (req.body ?? {}) as { refreshToken?: unknown };
  const fromBody = typeof bodyToken === "string" && bodyToken ? bodyToken : null;
  const cookieWanted = !fromBody && wantsCookieSession(req);
  const fromCookie = cookieWanted ? readSessionCookie(req) : null;
  const refreshToken = fromBody ?? fromCookie;
  if (!refreshToken) {
    if (cookieWanted) return res.status(401).json({ error: "You're not signed in." });
    return res.status(400).json({ error: "refreshToken is required" });
  }

  let rotated;
  try {
    rotated = await rotateRefreshToken(refreshToken, { cookie: Boolean(fromCookie) });
  } catch (error) {
    if (fromCookie) clearSessionCookie(res);
    throw error;
  }
  await enforceDueExit(rotated.userId);
  const { user, roles, permissions, employeeId } = await loadUserContext(rotated.userId);
  if (user.disabledAt || user.employee?.status === "EXITED") {
    await revokeAllForUser(user.id, "account_disabled");
    if (fromCookie) clearSessionCookie(res);
    return res.status(401).json({ error: "This account has been deactivated." });
  }
  if (rotated.method === "PASSWORD" && workeasy360.ssoOnly) {
    await revokeFamily(rotated.familyId, "password_sign_in_disabled");
    return res.status(401).json({ error: "Sign in with WorkEasy360.", code: "WORKEASY360_SIGN_IN_REQUIRED" });
  }
  const accessToken = signAccessToken({
    sub: user.id,
    organizationId: user.organizationId,
    employeeId,
    roles,
    permissions,
    fam: rotated.familyId,
  });
  if (fromCookie) {
    if (rotated.refreshToken) setSessionCookie(res, rotated.refreshToken);
    return res.json({ accessToken, signInMethod: rotated.method === "WORKEASY360" ? "workeasy360" : "password" });
  }
  if (!rotated.refreshToken) throw new HttpError(401, "Your session has expired. Please sign in again.");
  return res.json({ accessToken, refreshToken: rotated.refreshToken });
});

// Signs out of HRMS only (WorkEasy360 sign-out is GET /api/auth/workeasy360/logout, after this).
// Ends the session named by the refresh token in the body or by the session cookie, and the one
// the bearer access token belongs to; its access tokens stop working at once.
router.post("/logout", async (req, res) => {
  const { refreshToken } = (req.body ?? {}) as { refreshToken?: unknown };
  if (typeof refreshToken === "string" && refreshToken) {
    await revokeRefreshToken(refreshToken);
  }
  const cookie = wantsCookieSession(req) ? readSessionCookie(req) : null;
  if (cookie) await revokeRefreshToken(cookie);
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      const { fam } = verifyAccessToken(header.slice("Bearer ".length));
      if (fam) await revokeFamily(fam, "signed_out");
    } catch {
      // An expired or foreign token names nothing to end.
    }
  }
  if (wantsCookieSession(req)) clearSessionCookie(res);
  return res.status(204).end();
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

// Changes the password, signs out every other session, and returns fresh tokens for this one.
router.post("/change-password", passwordSignInAllowed, requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
  if (!user.passwordHash) return res.status(400).json({ error: NO_PASSWORD });
  if (!(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) {
    return res.status(401).json({ error: "Your current password is incorrect." });
  }
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    return res.status(400).json({ error: "Choose a password different from your current one." });
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(parsed.data.newPassword, BCRYPT_COST), mustChangePassword: false },
  });
  await revokeAllForUser(user.id, "password_changed");
  return res.json(await issueSession(user.id));
});

// Lets the sign-in page know which ways in exist: password (unless WorkEasy360 is the only
// one), self-service password reset and registration, and "Continue with WorkEasy360".
router.get("/config", (_req, res) => {
  const passwordSignIn = !workeasy360.ssoOnly;
  res.json({
    emailEnabled: passwordSignIn && isEmailEnabled(),
    registrationEnabled: passwordSignIn && registrationOpen(),
    passwordSignIn,
    workeasy360: {
      enabled: workeasy360.configured,
      signOut: workeasy360.signOutAvailable,
      // Where the "no access" / "no seat" pages send people (empty: no link).
      storeUrl: workeasy360.configured ? workeasy360.storeUrl : "",
      // Sign-up is WorkEasy360's: where "Create an account" goes (empty: through /login).
      signupUrl: workeasy360.configured ? workeasy360.signupUrl : "",
    },
  });
});

const forgotSchema = z.object({
  organizationSlug: z.string().trim().toLowerCase().min(1).max(48),
  email: z.string().trim().toLowerCase().email().max(254),
});

// Always answers the same way, so it can't be used to discover which accounts exist.
router.post("/forgot-password", passwordSignInAllowed, async (req, res) => {
  const parsed = forgotSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  if (!isEmailEnabled()) {
    return res.status(503).json({ error: "Password reset by email isn't available. Ask your HR admin to reset it." });
  }

  const user = await prisma.user.findFirst({
    where: { email: parsed.data.email, organization: { slug: parsed.data.organizationSlug } },
    include: { employee: { select: { firstName: true, status: true } } },
  });
  if (user && user.employee?.status !== "EXITED") {
    const token = await createPasswordToken(user.id, "RESET", RESET_TTL_MS);
    sendPasswordResetEmail({ to: user.email, firstName: user.employee?.firstName ?? "there", token, requestedByHr: false });
  }
  return res.json({ ok: true });
});

const tokenSchema = z.object({ token: z.string().min(20).max(200) });

// Checks a set/reset-password link before showing the form.
router.post("/password-token", passwordSignInAllowed, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "This link is invalid or has expired. Ask for a new one." });
  const row = await findValidPasswordToken(parsed.data.token);
  return res.json({
    purpose: row.purpose,
    email: row.user.email,
    organizationSlug: row.user.organization.slug,
    organizationName: row.user.organization.name,
  });
});

const resetSchema = z.object({ token: z.string().min(20).max(200), newPassword: passwordSchema });

// Sets a password from an emailed link (welcome invite or reset). The user then signs in
// normally, so two-factor authentication still applies.
router.post("/reset-password", passwordSignInAllowed, async (req, res) => {
  const parsed = resetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const row = await consumePasswordToken(parsed.data.token);
  await prisma.user.update({
    where: { id: row.userId },
    data: {
      passwordHash: await bcrypt.hash(parsed.data.newPassword, BCRYPT_COST),
      mustChangePassword: false,
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });
  await revokeAllForUser(row.userId, "password_reset");
  return res.json({ organizationSlug: row.user.organization.slug, email: row.user.email });
});

router.get("/me", requireAuth, async (req, res) => {
  const { user, roles, permissions } = await loadUserContext(req.user!.sub);
  return res.json({
    id: user.id,
    email: user.email,
    organizationId: user.organizationId,
    employee: user.employee,
    roles,
    permissions,
    totpEnabled: user.totpEnabled,
    mustChangePassword: user.mustChangePassword,
    // How this session signed in, and whether the account has a password of its own here.
    signInMethod: req.authSession?.method === "WORKEASY360" ? "workeasy360" : "password",
    hasPassword: Boolean(user.passwordHash),
  });
});

router.post("/2fa/setup", passwordSignInAllowed, requireAuth, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
  // Two-step verification here guards the password sign-in; WorkEasy360 has its own.
  if (!user.passwordHash) return res.status(400).json({ error: NO_PASSWORD });
  // Re-running setup would silently replace a working authenticator; require turning it off first.
  if (user.totpEnabled) {
    return res.status(409).json({ error: "Two-factor authentication is already on. Turn it off first to set it up again." });
  }
  const secret = generateTotpSecret();
  await prisma.user.update({ where: { id: user.id }, data: { totpSecret: secret, lastTotpStep: null } });

  const otpauthUrl = generateTotpURI({ issuer: "WorkEasy360 HRMS", label: user.email, secret });
  return res.json({ secret, otpauthUrl });
});

const verifySchema = z.object({ token: totpCode });

router.post("/2fa/verify", passwordSignInAllowed, requireAuth, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
  if (user.totpEnabled) return res.status(409).json({ error: "Two-factor authentication is already on." });
  if (!user.totpSecret) return res.status(400).json({ error: "Start the setup first." });

  if (!(await verifyTotpOnce(user, parsed.data.token))) {
    return res.status(400).json({ error: BAD_CODE });
  }

  await prisma.user.update({ where: { id: user.id }, data: { totpEnabled: true } });
  return res.json({ totpEnabled: true });
});

const disableSchema = z.object({ password: z.string().min(1).max(128), token: totpCode });

// Turning 2FA off needs both factors, so a stolen password alone can't remove it.
router.post("/2fa/disable", requireAuth, async (req, res) => {
  const parsed = disableSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
  if (!user.passwordHash) return res.status(400).json({ error: NO_PASSWORD });
  if (!(await bcrypt.compare(parsed.data.password, user.passwordHash))) {
    return res.status(401).json({ error: "Incorrect password." });
  }
  if (user.totpEnabled && !(await verifyTotpOnce(user, parsed.data.token))) {
    return res.status(401).json({ error: BAD_CODE });
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { totpEnabled: false, totpSecret: null, lastTotpStep: null },
  });
  return res.json({ totpEnabled: false });
});

const loginVerifySchema = z.object({ mfaToken: z.string().min(1).max(2048), token: totpCode });

router.post("/2fa/login-verify", passwordSignInAllowed, async (req, res) => {
  const parsed = loginVerifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  let userId: string;
  try {
    userId = verifyMfaToken(parsed.data.mfaToken).sub;
  } catch {
    return res.status(401).json({ error: "Your sign-in attempt expired. Please sign in again." });
  }

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: { employee: { select: { status: true } } },
  });
  assertCanSignIn(user);
  if (!(await verifyTotpOnce(user, parsed.data.token))) {
    await recordFailedAttempt(user.id);
    return res.status(401).json({ error: BAD_CODE });
  }

  if (user.failedLoginCount || user.lockedUntil) await clearFailedAttempts(user.id);
  return res.json(await issueSession(user.id));
});

export default router;
