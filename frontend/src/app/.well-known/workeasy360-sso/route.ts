import { API_URL } from "@/lib/api";

/**
 * GET /.well-known/workeasy360-sso - WorkEasy360's automatic sign-in setup document (platform
 * ADR-074 section 3), served by the API. On the WorkEasy360 shared host only /api/* reaches the
 * API, so this path lands on the web app, which forwards it to the API's copy at
 * /api/auth/workeasy360/setup-document (backend/src/workeasy360/wellKnown.ts).
 *
 * Only `challenge` is forwarded; the answer (JSON, public keys only, or an error) is passed
 * through as it is, never cached.
 */
const TIMEOUT_MS = 8000;
const MAX_BYTES = 64 * 1024;

export async function GET(request: Request): Promise<Response> {
  const challenge = new URL(request.url).searchParams.get("challenge");
  const target = new URL(`${API_URL}/auth/workeasy360/setup-document`);
  if (challenge !== null) target.searchParams.set("challenge", challenge);
  try {
    const upstream = await fetch(target, {
      cache: "no-store",
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await upstream.text();
    if (body.length > MAX_BYTES) return json({ error: "temporarily_unavailable" }, 503);
    return new Response(body, {
      status: upstream.status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  } catch {
    return json({ error: "temporarily_unavailable" }, 503);
  }
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
