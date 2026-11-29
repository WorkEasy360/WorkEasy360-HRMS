import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";

/**
 * The direct-visit rule (platform integration guide section 6b): the sign-out marker and the
 * 60-second loop guard. Runs on Node's own test runner with a minimal cookie jar standing in
 * for the browser:
 *
 *   cd backend && node --import tsx --test ../frontend/src/lib/auto-sign-in.test.ts
 */

let now = 0;
const jar = new Map<string, { value: string; expires: number | null }>();
const assigned: string[] = [];

const fakeDocument = {
  get cookie(): string {
    return [...jar.entries()]
      .filter(([, c]) => c.expires === null || c.expires > now)
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
  },
  set cookie(raw: string) {
    const [pair, ...attributes] = raw.split(";").map((part) => part.trim());
    const [name, value] = pair.split("=");
    const maxAge = attributes.find((a) => a.toLowerCase().startsWith("max-age="));
    const seconds = maxAge ? Number(maxAge.split("=")[1]) : null;
    if (seconds !== null && seconds <= 0) jar.delete(name);
    else jar.set(name, { value, expires: seconds === null ? null : now + seconds * 1000 });
  },
};
Object.assign(globalThis, {
  document: fakeDocument,
  window: { location: { protocol: "https:", assign: (url: string) => assigned.push(url) } },
});

let m: typeof import("./auto-sign-in");
before(async () => {
  m = await import("./auto-sign-in");
});
const markSignedOut = () => m.markSignedOut();
const clearAutoSignInMarkers = () => m.clearAutoSignInMarkers();
const mayStartAutomatically = (config: Parameters<typeof m.mayStartAutomatically>[0]) => m.mayStartAutomatically(config);
const startAutomatically = (next: string) => m.startAutomatically(next);
const AUTO_START_COOKIE = "hrms_w360_auto";
const SIGNED_OUT_COOKIE = "hrms_w360_signed_out";

const SSO_ONLY = { passwordSignIn: false, workeasy360: { enabled: true } };

beforeEach(() => {
  assert.equal(m.AUTO_START_COOKIE, AUTO_START_COOKIE);
  assert.equal(m.SIGNED_OUT_COOKIE, SIGNED_OUT_COOKIE);
  jar.clear();
  assigned.length = 0;
  now = 1_000_000;
});

describe("automatic sign-in on a direct visit", () => {
  it("starts the sign-in for the page when HRMS is SSO-only and there is no marker", () => {
    assert.equal(mayStartAutomatically(SSO_ONLY), true);
    startAutomatically("/leave?tab=mine");
    assert.equal(assigned.length, 1);
    assert.match(assigned[0], /\/auth\/workeasy360\/start\?next=%2Fleave%3Ftab%3Dmine$/);
  });

  it("is unchanged when password sign-in is on, WorkEasy360 is off, or the config is unknown", () => {
    assert.equal(mayStartAutomatically({ passwordSignIn: true, workeasy360: { enabled: true } }), false);
    assert.equal(mayStartAutomatically({ workeasy360: { enabled: true } }), false);
    assert.equal(mayStartAutomatically({ passwordSignIn: false, workeasy360: { enabled: false } }), false);
    assert.equal(mayStartAutomatically(null), false);
  });

  it("loop guard: no second automatic start within 60 s of one that left no session", () => {
    startAutomatically("/dashboard");
    assert.ok(jar.has(AUTO_START_COOKIE));
    now += 59_000;
    assert.equal(mayStartAutomatically(SSO_ONLY), false);
    now += 2_000;
    assert.equal(mayStartAutomatically(SSO_ONLY), true);
  });

  it("sign-out marker: after a sign-out of HRMS, never automatically, until the next sign-in", () => {
    markSignedOut();
    const marker = jar.get(SIGNED_OUT_COOKIE);
    assert.ok(marker);
    assert.equal(marker.expires, null, "a browser-session cookie");
    now += 24 * 3600 * 1000;
    assert.equal(mayStartAutomatically(SSO_ONLY), false);
    clearAutoSignInMarkers();
    assert.equal(mayStartAutomatically(SSO_ONLY), true);
  });

  it("the cookies are host-only, Path=/, SameSite=Lax and Secure over https", () => {
    const written: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(fakeDocument, "cookie")!;
    Object.defineProperty(fakeDocument, "cookie", {
      configurable: true,
      get: descriptor.get,
      set(raw: string) {
        written.push(raw);
        descriptor.set!.call(fakeDocument, raw);
      },
    });
    try {
      markSignedOut();
      startAutomatically("/dashboard");
    } finally {
      Object.defineProperty(fakeDocument, "cookie", descriptor);
    }
    for (const raw of written) {
      assert.match(raw, /; Path=\//);
      assert.match(raw, /; SameSite=Lax/);
      assert.match(raw, /; Secure/);
      assert.doesNotMatch(raw, /domain=/i);
    }
  });
});
