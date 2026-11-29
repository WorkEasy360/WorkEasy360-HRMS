import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { API_URL, workeasy360SignInUrl, workeasy360SignOutUrl } from "./api";
import { isNativeApp } from "./native";

/**
 * WorkEasy360 sign-in, sign-up and sign-out from the Android app, the way the web does them -
 * but in the SYSTEM browser (Chrome Custom Tabs), never in the app's WebView (RFC 8252). The
 * server half is backend/src/workeasy360/appHandoff.ts:
 *
 * 1. a random verifier is kept here (localStorage of the WebView), and the browser opens the
 *    usual /start with app_challenge = BASE64URL(SHA-256(verifier));
 * 2. after the usual checks the browser comes back to com.workeasy360.hrms://signed-in?code=...
 *    (or ?sso_error=...), which Android gives to this app (appUrlOpen);
 * 3. the code and the verifier are posted to /app-handoff, which sets the session cookie in this
 *    WebView; the page then loads `next`, signed in.
 *
 * In a browser every helper here falls back to the plain web behaviour.
 */
const VERIFIER_KEY = "hrms_w360_app_verifier";
const RETURN_PREFIX = "com.workeasy360.hrms://signed-in";

/** The app can sign in with WorkEasy360 (an APK from before this release cannot: no Browser plugin). */
export function appSignInSupported(): boolean {
  return isNativeApp() && Capacitor.isPluginAvailable("Browser") && Capacitor.isPluginAvailable("App");
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function newVerifierAndChallenge(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

/** "Continue with WorkEasy360": the system browser in the app, a navigation on the web. */
export async function continueWithWorkeasy360(next = "/dashboard"): Promise<void> {
  if (!appSignInSupported()) {
    window.location.assign(workeasy360SignInUrl(next));
    return;
  }
  const { verifier, challenge } = await newVerifierAndChallenge();
  try {
    localStorage.setItem(VERIFIER_KEY, verifier);
  } catch {
    // Without storage the hand-over cannot be proven; the server will refuse it as expired.
  }
  await Browser.open({ url: `${workeasy360SignInUrl(next)}&app_challenge=${challenge}` });
}

/** WorkEasy360's own pages (sign-up, the Store): the system browser in the app. */
export function openWorkeasy360Page(url: string): void {
  if (appSignInSupported()) void Browser.open({ url });
  else window.location.assign(url);
}

/**
 * "Sign out of HRMS and WorkEasy360": WorkEasy360's session lives in the system browser, so its
 * sign-out runs there. The app itself is already signed out of HRMS, and its layout shows the
 * sign-in page (the sign-out marker stops an automatic start).
 */
export function workeasy360SignOut(): void {
  if (appSignInSupported()) {
    void Browser.open({ url: workeasy360SignOutUrl() });
  } else {
    window.location.assign(workeasy360SignOutUrl());
  }
}

let listening = false;

/** Receives the browser's return (once per page load). A no-op outside the app. */
export function listenForAppSignIn(): void {
  if (listening || !appSignInSupported()) return;
  listening = true;
  void App.addListener("appUrlOpen", ({ url }) => {
    if (url.startsWith(RETURN_PREFIX)) void finishAppSignIn(url);
  });
  // Android may have closed the app while the browser was open: the return is then the launch URL.
  void App.getLaunchUrl()
    .then((launch) => {
      if (launch?.url?.startsWith(RETURN_PREFIX)) void finishAppSignIn(launch.url);
    })
    .catch(() => undefined);
}

const HANDLED_KEY = "hrms_w360_app_handled";

async function finishAppSignIn(url: string): Promise<void> {
  // Each return is handled once, whichever way it arrived (the launch URL stays the same for
  // later page loads of this process).
  try {
    if (sessionStorage.getItem(HANDLED_KEY) === url) return;
    sessionStorage.setItem(HANDLED_KEY, url);
  } catch {}
  void Browser.close().catch(() => undefined);
  const query = new URL(url.replace(RETURN_PREFIX, "https://app.invalid/signed-in")).searchParams;
  let verifier = "";
  try {
    verifier = localStorage.getItem(VERIFIER_KEY) ?? "";
    localStorage.removeItem(VERIFIER_KEY);
  } catch {}
  const error = query.get("sso_error");
  if (error) {
    window.location.replace(`/login?sso_error=${encodeURIComponent(error.slice(0, 64))}`);
    return;
  }
  const code = query.get("code") ?? "";
  try {
    const res = await fetch(`${API_URL}/auth/workeasy360/app-handoff`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, verifier }),
    });
    if (!res.ok) throw new Error(String(res.status));
    const { next } = (await res.json()) as { next?: string };
    // A full load: the auth context renews its access token from the new session cookie.
    window.location.replace(typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard");
  } catch {
    window.location.replace("/login?sso_error=expired");
  }
}
