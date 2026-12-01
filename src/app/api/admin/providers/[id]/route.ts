import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import type { AuthStyle, Provider } from "@/lib/types";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, name, slug, base_url, auth_style, chat_path, notes, proxy_urls, is_active, created_at";

const MAX_NAME = 100;
const MAX_SLUG = 64;
const MAX_PATH = 200;
const MAX_NOTES = 2000;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AUTH_STYLES: readonly AuthStyle[] = ["bearer", "x-api-key"];
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

interface RouteContext {
  params: Promise<{ id: string }>;
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function ok(payload: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function gate(): Promise<Gate> {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, res: fail("Sign in required.", 401) };
  if (!(await isAdmin(user.id))) {
    return { ok: false, res: fail("Admin access required.", 403) };
  }
  return { ok: true, userId: user.id };
}

async function bodyObject(req: Request): Promise<Record<string, unknown> | null> {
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

function trimmed(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.hash = "";
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.origin}${path}${url.search}`;
  } catch {
    return null;
  }
}

function normalizePath(value: string): string | null {
  const raw = value.trim();
  if (raw.length === 0 || raw.length > MAX_PATH) return null;
  if (/\s/.test(raw)) return null;
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return path.replace(/\/{2,}/g, "/");
}

// Array or newline/comma string -> trimmed, de-duplicated http(s) URLs.
function normalizeProxyUrls(value: unknown): string[] | null {
  if (value === null) return [];
  let entries: unknown[];
  if (Array.isArray(value)) entries = value;
  else if (typeof value === "string") entries = value.split(/[\r\n,]+/);
  else return null;

  const urls: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const raw = entry.trim();
    if (raw.length === 0 || urls.includes(raw)) continue;
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    } catch {
      continue;
    }
    urls.push(raw);
  }
  return urls;
}

export async function GET(
  _req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid provider id.", 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("providers")
    .select(COLUMNS)
    .eq("id", id)
    .maybeSingle<Provider>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Provider not found.", 404);

  return ok({ ok: true, provider: data });
}

export async function PATCH(
  req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid provider id.", 400);

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const patch: {
    name?: string;
    slug?: string;
    base_url?: string;
    auth_style?: AuthStyle;
    chat_path?: string;
    notes?: string | null;
    proxy_urls?: string[];
    is_active?: boolean;
  } = {};

  if ("name" in body) {
    const name = trimmed(body.name, MAX_NAME);
    if (name.length === 0) return fail("name must not be empty.", 400);
    patch.name = name;
  }

  if ("slug" in body) {
    const slug = trimmed(body.slug, MAX_SLUG);
    if (!SLUG_RE.test(slug)) {
      return fail("slug must be lowercase letters, digits and single hyphens.", 400);
    }
    patch.slug = slug;
  }

  if ("base_url" in body) {
    const baseUrl = normalizeUrl(trimmed(body.base_url, 2048));
    if (!baseUrl) return fail("base_url must be an http(s) URL.", 400);
    patch.base_url = baseUrl;
  }

  if ("auth_style" in body) {
    if (
      typeof body.auth_style !== "string" ||
      !AUTH_STYLES.includes(body.auth_style as AuthStyle)
    ) {
      return fail(`auth_style must be one of: ${AUTH_STYLES.join(", ")}.`, 400);
    }
    patch.auth_style = body.auth_style as AuthStyle;
  }

  if ("chat_path" in body) {
    const chatPath = normalizePath(trimmed(body.chat_path, MAX_PATH));
    if (!chatPath) return fail("chat_path must be a single path with no spaces.", 400);
    patch.chat_path = chatPath;
  }

  if ("notes" in body) {
    if (body.notes !== null && typeof body.notes !== "string") {
      return fail("notes must be a string or null.", 400);
    }
    patch.notes = body.notes === null ? null : trimmed(body.notes, MAX_NOTES) || null;
  }

  if ("proxy_urls" in body) {
    const proxyUrls = normalizeProxyUrls(body.proxy_urls);
    if (proxyUrls === null) {
      return fail("proxy_urls must be an array or a newline/comma separated string.", 400);
    }
    patch.proxy_urls = proxyUrls;
  }

  if ("is_active" in body) {
    if (typeof body.is_active !== "boolean") {
      return fail("is_active must be a boolean.", 400);
    }
    patch.is_active = body.is_active;
  }

  if (Object.keys(patch).length === 0) {
    return fail("Nothing to update.", 400);
  }

  const db = createServiceClient();
  const { data, error } = await db
    .from("providers")
    .update(patch)
    .eq("id", id)
    .select(COLUMNS)
    .maybeSingle<Provider>();

  if (error) {
    if (error.code === "23505") {
      return fail("A provider with that name or slug already exists.", 409);
    }
    return fail(error.message, 500);
  }
  if (!data) return fail("Provider not found.", 404);

  return ok({ ok: true, provider: data });
}

export async function DELETE(
  _req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid provider id.", 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("providers")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Provider not found.", 404);

  return ok({ ok: true, id: data.id });
}
