import express from "express";
import { rateLimit } from "../middleware/rateLimit";
import { describe, workeasy360Client } from "./client";
import { workeasy360 } from "./settings";

/**
 * GET /.well-known/workeasy360-sso - the automatic sign-in setup document (platform ADR-074
 * section 3, schema `workeasy360-sso/1`). WorkEasy360's setup check fetches it with
 * `?challenge=<random>` and registers HRMS from it: the addresses, and the PUBLIC key.
 *
 * - The document holds no secret: the key set is built from the public key object
 *   (client.publicJwk), never from the private key's JWK.
 * - With a challenge it adds `proof`, a short-lived JWT signed with the client key
 *   (client.setupProof) that shows this host holds the key it publishes.
 * - Every address is derived from WORKEASY360_REDIRECT_URI's origin, the public origin the
 *   platform checks them against (they must all be on the application's own host and port).
 *
 * 404 when this deployment does not sign in with WorkEasy360 (the platform then shows
 * "Pending Configuration"); 400 for a malformed challenge; 503 when the key is unreadable.
 */
export const WELL_KNOWN_PATH = "/.well-known/workeasy360-sso";
/**
 * The same document under /api, for hosts that route only /api/* to this API (the WorkEasy360
 * shared host): there the web app serves /.well-known/workeasy360-sso by forwarding here
 * (frontend/src/app/.well-known/workeasy360-sso/route.ts).
 */
export const SETUP_DOCUMENT_PATH = "/api/auth/workeasy360/setup-document";
export const SCHEMA = "workeasy360-sso/1";
/** Not the Django connector's name, so the platform's connector-version rule does not apply. */
export const CONNECTOR = { name: "workeasy360-hrms-node", version: "1.0.0" };
/** The platform sends secrets.token_urlsafe(32) (43 characters); allow some room, nothing else. */
const CHALLENGE = /^[A-Za-z0-9_-]{16,128}$/;

const router = express.Router();

// The proof costs a signature: a per-IP ceiling (the platform checks every 5 minutes at most).
const limiter = rateLimit({ windowMs: 60_000, max: 30, message: "Too many requests. Please slow down." });

router.get([WELL_KNOWN_PATH, SETUP_DOCUMENT_PATH], limiter, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!workeasy360.configured) return res.status(404).json({ error: "not_found" });
  const raw = req.query.challenge;
  if (raw !== undefined && (typeof raw !== "string" || !CHALLENGE.test(raw))) {
    return res.status(400).json({ error: "invalid_challenge" });
  }
  try {
    return res.json(await buildDocument(typeof raw === "string" ? raw : undefined));
  } catch (error) {
    console.error(JSON.stringify({ msg: "workeasy360.well_known_failed", detail: describe(error) }));
    return res.status(503).json({ error: "temporarily_unavailable" });
  }
});

export async function buildDocument(challenge?: string): Promise<Record<string, unknown>> {
  const client = workeasy360Client();
  const origin = new URL(workeasy360.redirectUri).origin;
  const document: Record<string, unknown> = {
    schema: SCHEMA,
    product_code: workeasy360.productCode,
    client_id: workeasy360.clientId,
    issuer: workeasy360.issuer,
    token_endpoint_auth_method: "private_key_jwt",
    connector: CONNECTOR,
    scopes: workeasy360.scopes,
    sign_in_mode: workeasy360.ssoOnly ? "sso_only" : "sso_optional",
    launch_url: `${origin}/api/auth/workeasy360/start`,
    login_url: `${origin}/login`,
    redirect_uris: [workeasy360.redirectUri],
    post_logout_redirect_uris: workeasy360.postLogoutRedirectUri ? [workeasy360.postLogoutRedirectUri] : [],
    backchannel_logout_uri: `${origin}/api/auth/workeasy360/backchannel-logout`,
    jwks: { keys: [await client.publicJwk()] },
  };
  if (challenge) document.proof = await client.setupProof(challenge);
  return document;
}

export default router;
