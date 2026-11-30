import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import { upstreamHeaders, upstreamUrl } from "@/lib/gateway";
import type { Provider, UpstreamKey } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

function reply(payload: Record<string, unknown>, status = 200) {
  return NextResponse.json(payload, { status, headers: { "cache-control": "no-store" } });
}

// Keep the existing probe's host policy; reject redirects so credentials never cross origins.
function allowedUrl(value: string): boolean {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host.startsWith("169.254.") || host === "[::ffff:a9fe:a9fe]") return false;
  const allow = (process.env.UPSTREAM_HOST_ALLOWLIST ?? "")
    .split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return !allow.length || allow.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const supabase = await createSupabaseServer();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return reply({ ok: false, error: "Sign in required." }, 401);
  if (!(await isAdmin(user.id))) return reply({ ok: false, error: "Admin access required." }, 403);

  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return reply({ ok: false, error: "Invalid provider id." }, 400);
  }
  const db = createServiceClient();
  const { data: provider, error: providerError } = await db.from("providers")
    .select("id, name, slug, base_url, auth_style, chat_path, notes, is_active, created_at")
    .eq("id", id).maybeSingle<Provider>();
  if (providerError) return reply({ ok: false, error: "Could not load provider." }, 500);
  if (!provider) return reply({ ok: false, error: "Provider not found." }, 404);

  const { data: key, error: keyError } = await db.from("upstream_keys")
    .select("id, label, base_url, api_key, quota_check_url, is_active, status, req_used, error_count, cooldown_until, last_checked_at, last_used_at, created_at")
    .eq("provider_id", id).eq("is_active", true)
    .order("created_at", { ascending: true }).order("id", { ascending: true })
    .limit(1).maybeSingle<UpstreamKey>();
  if (keyError) return reply({ ok: false, error: "Could not load a provider key." }, 500);
  if (!key) return reply({ ok: false, error: "No active keys for this provider. Import or enable a key first." }, 400);

  const startedAt = performance.now();
  try {
    // Models is independent of the configured chat path; retain provider origin and auth style.
    const upstream = { ...key, provider: { ...provider, chat_path: "" } };
    const url = upstreamUrl(upstream, "models");
    if (!allowedUrl(url)) return reply({ ok: false, error: "Provider URL is not allowed." }, 400);
    const response = await fetch(url, {
      method: "GET",
      headers: upstreamHeaders(upstream, "openai"),
      signal: AbortSignal.timeout(8_000),
      redirect: "error",
      cache: "no-store",
    });
    // Never return an upstream body: error responses can echo credentials.
    await response.body?.cancel();
    const latency_ms = Math.round(performance.now() - startedAt);
    if (!response.ok) {
      return reply({ ok: false, error: `Models endpoint returned HTTP ${response.status}.`, http_status: response.status, latency_ms }, 502);
    }
    return reply({ ok: true, http_status: response.status, latency_ms });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return reply({
      ok: false,
      error: timedOut ? "Models request timed out after 8 seconds." : "Models request failed. Check the provider URL and network access; redirects are not followed.",
      http_status: null,
      latency_ms: Math.round(performance.now() - startedAt),
    }, timedOut ? 504 : 502);
  }
}
