import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import { sha256Hex } from "@/lib/crypto";
import { readBearer } from "@/lib/http";
import type { ApiKey, Endpoint, Profile, UpstreamKey } from "@/lib/types";

export interface Authed {
  userId: string;
  key: ApiKey;
  profile: Profile;
  db: SupabaseClient;
}

export type AuthResult =
  | { ok: true; auth: Authed }
  | { ok: false; status: number; type: string; message: string };

const KEY_PREFIX = "sk-hub-";

export async function authenticate(req: Request): Promise<AuthResult> {
  const token = readBearer(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      type: "invalid_api_key",
      message:
        "No API key provided. Send Authorization: Bearer sk-hub-... or x-api-key.",
    };
  }
  if (!token.startsWith(KEY_PREFIX)) {
    return {
      ok: false,
      status: 401,
      type: "invalid_api_key",
      message: "Malformed API key. Keys start with sk-hub-.",
    };
  }

  const db = createServiceClient();
  const hash = await sha256Hex(token);
  const { data: key } = await db
    .from("api_keys")
    .select(
      "id, user_id, name, key_prefix, key_hash, key_display, quota_limit, credits_used, rpm_limit, is_active, last_used_at, created_at",
    )
    .eq("key_hash", hash)
    .maybeSingle<ApiKey>();

  if (!key) {
    return {
      ok: false,
      status: 401,
      type: "invalid_api_key",
      message: "API key not found.",
    };
  }
  if (!key.is_active) {
    return {
      ok: false,
      status: 403,
      type: "key_disabled",
      message: "This API key is disabled.",
    };
  }

  const { data: profile } = await db
    .from("profiles")
    .select("id, email, role, balance_credits, is_banned, created_at")
    .eq("id", key.user_id)
    .maybeSingle<Profile>();

  if (!profile) {
    return {
      ok: false,
      status: 401,
      type: "invalid_api_key",
      message: "Key owner no longer exists.",
    };
  }
  if (profile.is_banned) {
    return {
      ok: false,
      status: 403,
      type: "account_banned",
      message: "This account is banned.",
    };
  }
  if (profile.balance_credits <= 0) {
    return {
      ok: false,
      status: 402,
      type: "insufficient_credits",
      message: "Credit balance is empty. Top up to keep using the gateway.",
    };
  }
  if (key.quota_limit !== null && key.credits_used >= key.quota_limit) {
    return {
      ok: false,
      status: 402,
      type: "key_quota_exceeded",
      message: "This API key reached its credit quota.",
    };
  }

  return { ok: true, auth: { userId: key.user_id, key, profile, db } };
}

export async function enforceRpm(
  db: SupabaseClient,
  key: ApiKey,
): Promise<boolean> {
  const { data, error } = await db.rpc("check_key_rpm", {
    p_api_key_id: key.id,
    p_rpm_limit: key.rpm_limit,
  });
  if (error) return true;
  return data !== false;
}

// A model may pin one key or narrow the pool to one provider. The provider's
// own base URL / auth style override whatever the key row carries, so a key can
// be moved between providers without rewriting it.
export interface RouteTarget {
  providerId: string | null;
  keyId: string | null;
}

interface ProviderBits {
  base_url: string;
  auth_style: "bearer" | "x-api-key";
  chat_path: string;
  is_active: boolean;
  proxy_urls: string[] | null;
}

export interface RoutedUpstream extends UpstreamKey {
  provider: ProviderBits | null;
}

const UPSTREAM_COLUMNS =
  "id, label, base_url, api_key, quota_check_url, is_active, status, req_used, error_count, cooldown_until, last_checked_at, last_used_at, created_at, provider:providers (base_url, auth_style, chat_path, is_active, proxy_urls)";

type RawRow = UpstreamKey & { provider: ProviderBits | ProviderBits[] | null };

function usable(row: RawRow, exclude: Set<string>): boolean {
  if (exclude.has(row.id)) return false;
  if (toRouted(row).provider?.is_active === false) return false;
  if (row.cooldown_until && Date.parse(row.cooldown_until) > Date.now()) return false;
  return true;
}

function toRouted(row: RawRow): RoutedUpstream {
  const provider = Array.isArray(row.provider) ? (row.provider[0] ?? null) : row.provider;
  return { ...row, provider: provider ?? null };
}

export async function pickUpstream(
  exclude: Set<string>,
  route?: RouteTarget | null,
): Promise<RoutedUpstream | null> {
  const db = createServiceClient();

  if (route?.keyId) {
    let pinned = db
      .from("upstream_keys")
      .select(UPSTREAM_COLUMNS)
      .eq("id", route.keyId)
      .eq("is_active", true)
      .in("status", ["healthy", "cooldown"]);
    if (route.providerId) pinned = pinned.eq("provider_id", route.providerId);
    const { data } = await pinned.maybeSingle<RawRow>();
    // A pin must never spill traffic into another key or provider.
    return data && usable(data, exclude) ? toRouted(data) : null;
  }

  // Eligibility includes joined provider state, so scan past rejected pages.
  const pageSize = 100;
  for (let from = 0; ; from += pageSize) {
    let query = db
      .from("upstream_keys")
      .select(UPSTREAM_COLUMNS)
      .eq("is_active", true)
      .in("status", ["healthy", "cooldown"]);
    if (route?.providerId) query = query.eq("provider_id", route.providerId);

    const { data, error } = await query
      .order("last_used_at", { ascending: true, nullsFirst: true })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error || !data) return null;
    for (const row of data as RawRow[]) {
      if (usable(row, exclude)) return toRouted(row);
    }
    if (data.length < pageSize) return null;
  }
}

export async function bumpUpstream(id: string): Promise<void> {
  const db = createServiceClient();
  await db.rpc("bump_upstream_req", { p_id: id });
}

export async function markUpstreamFailure(
  id: string,
  status: number,
): Promise<void> {
  const db = createServiceClient();
  const { data } = await db
    .from("upstream_keys")
    .select("error_count")
    .eq("id", id)
    .maybeSingle<{ error_count: number }>();

  const invalid = status === 401 || status === 403;
  const exhausted = status === 402;
  const cooldown = status === 429 || status >= 500;

  const patch: Record<string, unknown> = {
    error_count: (data?.error_count ?? 0) + 1,
    last_checked_at: new Date().toISOString(),
  };
  if (invalid) patch.status = "invalid";
  else if (exhausted) patch.status = "exhausted";
  else if (cooldown) {
    patch.status = "cooldown";
    patch.cooldown_until = new Date(Date.now() + 60_000).toISOString();
  }
  await db.from("upstream_keys").update(patch).eq("id", id);
}

export async function markUpstreamSuccess(id: string): Promise<void> {
  const db = createServiceClient();
  await db
    .from("upstream_keys")
    .update({
      status: "healthy",
      cooldown_until: null,
      last_used_at: new Date().toISOString(),
      last_checked_at: new Date().toISOString(),
    })
    .eq("id", id);
}

export interface UsageInput {
  auth: Authed;
  upstreamId: string | null;
  endpoint: Endpoint;
  model: string;
  promptTokens: number;
  completionTokens: number;
  credits: number;
  statusCode: number;
  latencyMs: number;
}

export async function recordUsage(input: UsageInput): Promise<void> {
  const { auth } = input;
  const total = input.promptTokens + input.completionTokens;
  const [inserted, deducted] = await Promise.all([
    auth.db
      .from("usage_logs")
      .insert({
        user_id: auth.userId,
        api_key_id: auth.key.id,
        upstream_key_id: input.upstreamId,
        endpoint: input.endpoint,
        model: input.model,
        prompt_tokens: input.promptTokens,
        completion_tokens: input.completionTokens,
        total_tokens: total,
        credits_charged: input.credits,
        status_code: input.statusCode,
        latency_ms: input.latencyMs,
      }),
    input.credits > 0
      ? auth.db.rpc("deduct_user_credits", {
          p_user_id: auth.userId,
          p_api_key_id: auth.key.id,
          p_amount: input.credits,
        })
      : Promise.resolve({ error: null }),
  ]);

  if (inserted.error) {
    console.error("usage_logs insert failed", {
      userId: auth.userId,
      keyId: auth.key.id,
      credits: input.credits,
      error: inserted.error.message,
    });
  }
  if (deducted.error) {
    console.error("deduct_user_credits failed", {
      userId: auth.userId,
      keyId: auth.key.id,
      credits: input.credits,
      error: deducted.error.message,
    });
  }
}

export function upstreamHeaders(
  upstream: RoutedUpstream,
  protocol: "openai" | "anthropic",
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: protocol === "anthropic" ? "text/event-stream" : "application/json",
  };
  if (protocol === "anthropic" || upstream.provider?.auth_style === "x-api-key") {
    headers["x-api-key"] = upstream.api_key;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.authorization = `Bearer ${upstream.api_key}`;
  }
  return headers;
}

export function joinUrlPath(base: string, suffix: string): string {
  // Join through URL so a stored query string survives on the right side of
  // the appended path (`https://x/v1?api-version=1` must not absorb it).
  const url = new URL(base);
  const root = url.pathname.replace(/\/+$/, "");
  const tail = suffix.replace(/^\/+/, "").replace(/\/+$/, "");
  // A provider saved with the full endpoint in base_url already carries the
  // suffix; appending it again posts to /v1/chat/completions/chat/completions.
  url.pathname =
    !tail || root.toLowerCase().endsWith(`/${tail.toLowerCase()}`)
      ? root || "/"
      : `${root}/${tail}`;
  return url.toString();
}

export function upstreamUrl(upstream: RoutedUpstream, path: string): string {
  return joinUrlPath(
    upstream.provider?.base_url ?? upstream.base_url,
    upstream.provider?.chat_path || path,
  );
}

// When the pool yields no key at all, the route has no upstream body to relay
// and would answer a bare "no upstream" 502. Name the state that blocked it so
// a quota-exhausted or disabled pin is not mistaken for a gateway bug.
export async function noUpstreamReason(route?: RouteTarget | null): Promise<string> {
  if (!route?.keyId) {
    return "No upstream key for this model is currently usable (cooling down, disabled or marked invalid).";
  }
  const db = createServiceClient();
  type PinRow = {
    provider_id: string | null;
    status: string;
    is_active: boolean;
    cooldown_until: string | null;
    provider: { is_active: boolean } | { is_active: boolean }[] | null;
  };
  const { data } = await db
    .from("upstream_keys")
    .select("provider_id, status, is_active, cooldown_until, provider:providers (is_active)")
    .eq("id", route.keyId)
    .maybeSingle<PinRow>();
  if (!data) return "The model's pinned upstream key no longer exists.";
  if (route.providerId && data.provider_id !== route.providerId) {
    return "The model's pinned upstream key does not belong to its provider.";
  }
  const provider = Array.isArray(data.provider) ? data.provider[0] : data.provider;
  if (provider && provider.is_active === false) return "The model's provider is disabled.";
  if (!data.is_active) return "The model's pinned upstream key is disabled.";
  if (data.status === "invalid") {
    return "The model's pinned upstream key was rejected by the upstream (401/403).";
  }
  if (data.status === "exhausted") return "The model's pinned upstream key is out of quota.";
  if (data.cooldown_until && Date.parse(data.cooldown_until) > Date.now()) {
    return "The model's pinned upstream key is cooling down after an upstream error; retry shortly.";
  }
  return "The model's pinned upstream key is unavailable.";
}

export function shouldFailover(status: number): boolean {
  return (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    status === 408 ||
    status === 429 ||
    status >= 500
  );
}
