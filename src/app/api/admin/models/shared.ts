import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

export const ALIAS_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_NAME = 120;
export const MAX_UPSTREAM_MODEL = 200;
export const MAX_CONTEXT = 2_000_000;
export const MAX_SORT = 1_000_000;

export const MODEL_COLUMNS =
  "id, alias, name, provider_id, upstream_key_id, upstream_model, context_window, price_in_per_mtok, price_out_per_mtok, is_active, sort, created_at, providers(name), upstream_keys(label)";

export interface ModelInput {
  alias: string;
  name: string;
  provider_id: string | null;
  upstream_key_id: string | null;
  upstream_model: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
  is_active: boolean;
  sort: number;
}

export type Validated =
  | { ok: true; value: ModelInput }
  | { ok: false; error: string };

export function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export function ok(payload: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(
    { ok: true, ...payload },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export function trimmed(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length === 0) return null;
  return text.slice(0, max);
}

/** null / "" / undefined → null, a UUID string → the UUID, otherwise undefined. */
export function refValue(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return undefined;
  const ref = value.trim();
  if (ref.length === 0) return null;
  return UUID_RE.test(ref) ? ref.toLowerCase() : undefined;
}

function integer(
  value: unknown,
  min: number,
  max: number,
): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

/**
 * Validates a full model payload (already merged with the existing row for
 * PATCH). Provider and key must exist, and a pinned key must belong to the
 * chosen provider.
 */
export async function validateModel(
  body: Record<string, unknown>,
): Promise<Validated> {
  const alias = trimmed(body.alias, 64)?.toLowerCase() ?? null;
  if (!alias || !ALIAS_RE.test(alias)) {
    return {
      ok: false,
      error:
        "alias must be 1-64 chars, start alphanumeric, and use only a-z 0-9 . _ : -.",
    };
  }

  const name = trimmed(body.name, MAX_NAME);
  if (!name) return { ok: false, error: "name is required (1-120 characters)." };

  const upstreamModel = trimmed(body.upstream_model, MAX_UPSTREAM_MODEL);
  if (!upstreamModel) {
    return { ok: false, error: "upstream_model is required (1-200 characters)." };
  }

  const providerId = refValue(body.provider_id);
  if (providerId === undefined) {
    return { ok: false, error: "provider_id must be a UUID or null." };
  }
  const keyId = refValue(body.upstream_key_id);
  if (keyId === undefined) {
    return { ok: false, error: "upstream_key_id must be a UUID or null." };
  }

  const context = integer(body.context_window, 1, MAX_CONTEXT);
  if (context === null) {
    return {
      ok: false,
      error: `context_window must be a whole number from 1 to ${MAX_CONTEXT}.`,
    };
  }

  const priceIn = integer(body.price_in_per_mtok, 0, Number.MAX_SAFE_INTEGER);
  if (priceIn === null) {
    return { ok: false, error: "price_in_per_mtok must be a whole number >= 0." };
  }
  const priceOut = integer(body.price_out_per_mtok, 0, Number.MAX_SAFE_INTEGER);
  if (priceOut === null) {
    return { ok: false, error: "price_out_per_mtok must be a whole number >= 0." };
  }

  const sort = integer(body.sort ?? 100, 0, MAX_SORT);
  if (sort === null) {
    return { ok: false, error: `sort must be a whole number from 0 to ${MAX_SORT}.` };
  }

  if (body.is_active !== undefined && typeof body.is_active !== "boolean") {
    return { ok: false, error: "is_active must be a boolean." };
  }

  const db = createServiceClient();

  if (providerId) {
    const { data, error } = await db
      .from("providers")
      .select("id")
      .eq("id", providerId)
      .maybeSingle<{ id: string }>();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "provider_id does not exist." };
  }

  if (keyId) {
    const { data, error } = await db
      .from("upstream_keys")
      .select("id, provider_id")
      .eq("id", keyId)
      .maybeSingle<{ id: string; provider_id: string | null }>();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "upstream_key_id does not exist." };
    if (providerId && data.provider_id !== providerId) {
      return {
        ok: false,
        error: "The pinned key does not belong to the chosen provider.",
      };
    }
  }

  return {
    ok: true,
    value: {
      alias,
      name,
      provider_id: providerId,
      upstream_key_id: keyId,
      upstream_model: upstreamModel,
      context_window: context,
      price_in_per_mtok: priceIn,
      price_out_per_mtok: priceOut,
      is_active: typeof body.is_active === "boolean" ? body.is_active : true,
      sort,
    },
  };
}

export async function bodyObject(
  req: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function isDuplicate(error: { code?: string | null }): boolean {
  return error.code === "23505";
}
