import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { hostAllowed } from "@/lib/egress";
import { getSettings, saveSettings } from "@/lib/settings";
import type { ModelEntry, Settings } from "@/lib/types";

function deny(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return deny(401, "Unauthorized");
  if (!(await isAdmin(session.userId))) return deny(403, "Forbidden");
  return null;
}

function asString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLen) return null;
  return trimmed;
}

function asInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function asPrice(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function asUrlOrEmpty(value: unknown): string | null {
  const raw = asString(value, 2048);
  if (raw === null) return null;
  if (raw === "") return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function asPricing(value: unknown): Settings["pricing"] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const inPerMtok = asPrice(record.in_per_mtok);
  const outPerMtok = asPrice(record.out_per_mtok);
  if (inPerMtok === null || outPerMtok === null) return null;
  return { in_per_mtok: inPerMtok, out_per_mtok: outPerMtok };
}

function asModels(value: unknown): ModelEntry[] | null {
  if (!Array.isArray(value)) return null;
  const models: ModelEntry[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;

    const id = asString(record.id, 120);
    const alias = asString(record.alias, 120);
    const upstreamModel = asString(record.upstream_model, 200);
    const name = asString(record.name, 200);
    if (!id || !alias || !upstreamModel || !name) return null;

    const contextWindow = asInt(record.context_window, 0, 100_000_000);
    const priceIn = asPrice(record.price_in_per_mtok);
    const priceOut = asPrice(record.price_out_per_mtok);
    if (contextWindow === null || priceIn === null || priceOut === null) return null;
    if (typeof record.active !== "boolean") return null;
    if (seen.has(alias)) return null;
    seen.add(alias);

    models.push({
      id,
      alias,
      upstream_model: upstreamModel,
      name,
      context_window: contextWindow,
      price_in_per_mtok: priceIn,
      price_out_per_mtok: priceOut,
      active: record.active,
    });
  }

  return models;
}

export async function GET(): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const settings = await getSettings();
  return NextResponse.json({ ok: true, settings });
}

export async function PATCH(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return deny(400, "Invalid JSON body");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return deny(400, "Invalid JSON body");
  }

  const patch: Partial<Settings> = {};

  if (body.site_name !== undefined) {
    const siteName = asString(body.site_name, 80);
    if (!siteName) return deny(400, "site_name must be a non-empty string");
    patch.site_name = siteName;
  }

  if (body.signup_bonus_credits !== undefined) {
    const bonus = asInt(body.signup_bonus_credits, 0, Number.MAX_SAFE_INTEGER);
    if (bonus === null) return deny(400, "signup_bonus_credits must be an integer >= 0");
    patch.signup_bonus_credits = bonus;
  }

  if (body.pricing !== undefined) {
    const pricing = asPricing(body.pricing);
    if (!pricing) {
      return deny(400, "pricing must be { in_per_mtok, out_per_mtok } with non-negative numbers");
    }
    patch.pricing = pricing;
  }

  if (body.payment_qr_url !== undefined) {
    const qr = asUrlOrEmpty(body.payment_qr_url);
    if (qr === null) return deny(400, "payment_qr_url must be an http(s) URL or empty");
    patch.payment_qr_url = qr;
  }

  if (body.payment_instructions !== undefined) {
    const instructions = asString(body.payment_instructions, 4000);
    if (instructions === null) return deny(400, "payment_instructions must be a string");
    patch.payment_instructions = instructions;
  }

  if (body.admin_webhook_url !== undefined) {
    const webhook = asUrlOrEmpty(body.admin_webhook_url);
    if (webhook === null) return deny(400, "admin_webhook_url must be an http(s) URL or empty");
    if (webhook !== "" && !hostAllowed(new URL(webhook).hostname)) {
      return deny(400, "admin_webhook_url host is not allowed");
    }
    patch.admin_webhook_url = webhook;
  }

  if (body.models !== undefined) {
    const models = asModels(body.models);
    if (!models) return deny(400, "models must be a valid ModelEntry array");
    patch.models = models;
  }

  if (Object.keys(patch).length === 0) {
    return deny(400, "No settings provided");
  }

  try {
    await saveSettings(patch);
  } catch (err) {
    return deny(500, err instanceof Error ? err.message : "Failed to save settings");
  }

  const settings = await getSettings();
  return NextResponse.json({ ok: true, settings });
}
