import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import type { AuthStyle, Provider, UpstreamStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, name, slug, base_url, auth_style, chat_path, notes, proxy_urls, is_active, created_at";

const MAX_NAME = 100;
const MAX_SLUG = 64;
const MAX_PATH = 200;
const MAX_NOTES = 2000;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AUTH_STYLES: readonly AuthStyle[] = ["bearer", "x-api-key"];

const STATUSES: readonly UpstreamStatus[] = [
  "healthy",
  "cooldown",
  "exhausted",
  "invalid",
];

interface KeyRef {
  provider_id: string;
  status: UpstreamStatus;
  is_active: boolean;
}

type StatusCounts = Record<UpstreamStatus, number> & { total: number };

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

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

function normalizePath(value: string, fallback: string): string | null {
  const raw = value.trim() || fallback;
  if (raw.length > MAX_PATH) return null;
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

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, "");
}

function parsePage(value: string | null): number {
  const page = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function emptyCounts(): StatusCounts {
  return { healthy: 0, cooldown: 0, exhausted: 0, invalid: 0, total: 0 };
}

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const page = parsePage(new URL(req.url).searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;
  const db = createServiceClient();

  const { data, error, count } = await db
    .from("providers")
    .select(COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + PAGE_SIZE - 1)
    .returns<Provider[]>();

  if (error) return fail(error.message, 500);

  const providers = data ?? [];
  const counts: Record<string, StatusCounts> = {};
  for (const provider of providers) counts[provider.id] = emptyCounts();

  if (providers.length > 0) {
    const { data: keys, error: keyError } = await db
      .from("upstream_keys")
      .select("provider_id, status, is_active")
      .in(
        "provider_id",
        providers.map((provider) => provider.id),
      )
      .returns<KeyRef[]>();

    if (keyError) return fail(keyError.message, 500);

    for (const key of keys ?? []) {
      const bucket = counts[key.provider_id];
      if (!bucket) continue;
      if (STATUSES.includes(key.status)) bucket[key.status] += 1;
      bucket.total += 1;
    }
  }

  const total = count ?? 0;
  return ok({
    ok: true,
    providers,
    counts,
    page,
    pageSize: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const name = trimmed(body.name, MAX_NAME);
  if (name.length === 0) return fail("name is required.", 400);

  const slug = trimmed(body.slug, MAX_SLUG) || slugify(name);
  if (slug.length === 0) return fail("slug could not be derived from name.", 400);
  if (!SLUG_RE.test(slug)) {
    return fail("slug must be lowercase letters, digits and single hyphens.", 400);
  }

  const baseUrl = normalizeUrl(trimmed(body.base_url, 2048));
  if (!baseUrl) return fail("base_url must be an http(s) URL.", 400);

  const authStyle = "auth_style" in body ? body.auth_style : "bearer";
  if (
    typeof authStyle !== "string" ||
    !AUTH_STYLES.includes(authStyle as AuthStyle)
  ) {
    return fail(`auth_style must be one of: ${AUTH_STYLES.join(", ")}.`, 400);
  }

  const chatPath = normalizePath(trimmed(body.chat_path, MAX_PATH), "/chat/completions");
  if (!chatPath) return fail("chat_path must be a single path with no spaces.", 400);

  let isActive = true;
  if ("is_active" in body) {
    if (typeof body.is_active !== "boolean") {
      return fail("is_active must be a boolean.", 400);
    }
    isActive = body.is_active;
  }

  const notes = trimmed(body.notes, MAX_NOTES) || null;

  let proxyUrls: string[] = [];
  if ("proxy_urls" in body) {
    const parsed = normalizeProxyUrls(body.proxy_urls);
    if (parsed === null) {
      return fail("proxy_urls must be an array or a newline/comma separated string.", 400);
    }
    proxyUrls = parsed;
  }

  const db = createServiceClient();
  const { data, error } = await db
    .from("providers")
    .insert({
      name,
      slug,
      base_url: baseUrl,
      auth_style: authStyle,
      chat_path: chatPath,
      notes,
      proxy_urls: proxyUrls,
      is_active: isActive,
    })
    .select(COLUMNS)
    .single<Provider>();

  if (error) {
    if (error.code === "23505") {
      return fail("A provider with that name or slug already exists.", 409);
    }
    return fail(error.message, 500);
  }

  return ok({ ok: true, provider: data }, 201);
}
