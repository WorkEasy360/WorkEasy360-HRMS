import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";
import express from "express";
import { libraries } from "./esm";
import router, { buildDocument, SCHEMA, SETUP_DOCUMENT_PATH, WELL_KNOWN_PATH } from "./wellKnown";

/**
 * /.well-known/workeasy360-sso (platform ADR-074 section 3), checked the way the platform's
 * `evaluate_document` checks it: schema, identity, every address on the application's host,
 * public signing keys only, and the proof. No database, no provider.
 */

const ISSUER = "https://accounts.workeasy360.com";
const HOST = "https://hrms.example.com";
const CHALLENGE = "f3V9u5qM2x0b4Yk7cR1tWnZ8aLpEoGhJsDiUvBy6Q-_";
const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];

function pem(type: "rsa" | "ec"): string {
  const pair =
    type === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

const saved = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});

function configure(keyPem: string, keyId: string): void {
  for (const key of Object.keys(process.env)) if (key.startsWith("WORKEASY360_")) delete process.env[key];
  Object.assign(process.env, {
    WORKEASY360_ISSUER: ISSUER,
    WORKEASY360_CLIENT_ID: "hrms-client-id",
    WORKEASY360_REDIRECT_URI: `${HOST}/api/auth/callback/workeasy360`,
    WORKEASY360_POST_LOGOUT_REDIRECT_URI: `${HOST}/login`,
    WORKEASY360_KEY_ID: keyId,
    WORKEASY360_PRIVATE_KEY: keyPem,
  });
}

async function verifyProof(document: Record<string, unknown>) {
  const { jose } = await libraries();
  const keys = (document.jwks as { keys: Array<Record<string, string>> }).keys;
  const token = document.proof as string;
  const header = jose.decodeProtectedHeader(token);
  const jwk = keys.find((k) => k.kid === header.kid);
  assert.ok(jwk, "the proof is signed with a published kid");
  assert.equal(header.typ, "w360-sso-setup+jwt");
  assert.equal(header.alg, jwk.alg);
  const { payload } = await jose.jwtVerify(token, await jose.importJWK(jwk, jwk.alg), {
    algorithms: [jwk.alg],
    audience: `${ISSUER}/sso-setup`,
    issuer: "hrms-client-id",
    subject: "hrms-client-id",
    requiredClaims: ["iat", "exp", "nonce"],
  });
  return payload;
}

describe("/.well-known/workeasy360-sso", () => {
  for (const [type, alg] of [["rsa", "RS256"], ["ec", "ES256"]] as const) {
    it(`describes this registration with PUBLIC ${alg} keys only, every address on the application's host`, async () => {
      configure(pem(type), `hrms-${type}-2026`);
      const document = await buildDocument();
      assert.equal(document.schema, SCHEMA);
      assert.equal(document.product_code, "workeasy_hrms");
      assert.equal(document.client_id, "hrms-client-id");
      assert.equal(document.issuer, ISSUER);
      assert.equal(document.token_endpoint_auth_method, "private_key_jwt");
      assert.notEqual((document.connector as { name: string }).name, "workeasy360-sso");
      assert.ok((document.scopes as string[]).includes("organization"));
      assert.equal(document.launch_url, `${HOST}/api/auth/workeasy360/start`);
      assert.deepEqual(document.redirect_uris, [`${HOST}/api/auth/callback/workeasy360`]);
      assert.deepEqual(document.post_logout_redirect_uris, [`${HOST}/login`]);
      assert.equal(document.backchannel_logout_uri, `${HOST}/api/auth/workeasy360/backchannel-logout`);
      for (const url of [document.launch_url, document.backchannel_logout_uri, ...(document.redirect_uris as string[])]) {
        assert.equal(new URL(url as string).origin, HOST);
      }
      const keys = (document.jwks as { keys: Array<Record<string, string>> }).keys;
      assert.equal(keys.length, 1);
      assert.equal(keys[0].kid, `hrms-${type}-2026`);
      assert.equal(keys[0].alg, alg);
      assert.equal(keys[0].use, "sig");
      for (const member of PRIVATE_MEMBERS) assert.ok(!(member in keys[0]), `no private member ${member}`);
      assert.ok(!JSON.stringify(document).includes("PRIVATE KEY"));
      assert.equal(document.proof, undefined, "no proof without a challenge");
    });

    it(`with ?challenge= adds a ${alg} proof: typ w360-sso-setup+jwt, aud <issuer>/sso-setup, iss = sub = client id, the nonce, at most 300 s`, async () => {
      configure(pem(type), `hrms-${type}-2026`);
      const payload = await verifyProof(await buildDocument(CHALLENGE));
      assert.equal(payload.nonce, CHALLENGE);
      assert.ok(Number(payload.exp) - Number(payload.iat) <= 300);
      assert.ok(typeof payload.jti === "string" && payload.jti.length > 0);
      // Never usable as a client assertion: its audience is not a token endpoint.
      assert.ok(!String(payload.aud).endsWith("/token"));
    });
  }

  it("serves 404 when not configured, 400 for a malformed challenge, and never caches", async () => {
    const app = express().use(router);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WELL_KNOWN_PATH}`;
    try {
      for (const key of Object.keys(process.env)) if (key.startsWith("WORKEASY360_")) delete process.env[key];
      assert.equal((await fetch(base)).status, 404);

      configure(pem("ec"), "hrms-ec-2026");
      for (const bad of ["short", "has space here and there!!", "x".repeat(200), "%3Cscript%3E1234567890"]) {
        const res = await fetch(`${base}?challenge=${bad}`);
        assert.equal(res.status, 400, bad);
      }
      const res = await fetch(`${base}?challenge=${CHALLENGE}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const document = (await res.json()) as Record<string, unknown>;
      assert.equal((await verifyProof(document)).nonce, CHALLENGE);

      // The same document under /api, for hosts that route only /api/* to the API.
      const viaApi = await fetch(`${base.replace(WELL_KNOWN_PATH, SETUP_DOCUMENT_PATH)}?challenge=${CHALLENGE}`);
      assert.equal(viaApi.status, 200);
      assert.equal((await verifyProof((await viaApi.json()) as Record<string, unknown>)).nonce, CHALLENGE);
      assert.equal((await fetch(`${base.replace(WELL_KNOWN_PATH, SETUP_DOCUMENT_PATH)}?challenge=short`)).status, 400);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
