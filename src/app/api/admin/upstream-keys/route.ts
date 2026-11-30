import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import type { UpstreamStatus } from "@/lib/types";

interface KeyRow {
  id: string;
  label: string;
  base_url: string;
  quota_check_url: string | null;
  is_active: boolean;
  status: UpstreamStatus;
  req_used: number;
  error_count: number;
  cooldown_until: string | null;
  last_checked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

const COLUMNS =
  "id, label, base_url, quota_check_url, is_active, status, req_used, error_count, cooldown_until, last_checked_at, last_used_at, created_at";

const EXISTING_CHUNK = 100;
const INSERT_CHUNK = 200;

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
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

function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return value.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function parsePage(value: string | null): number {
  const page = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function tailOf(key: string): string {
  return key.slice(-8);
}

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { searchParams } = new URL(req.url);
  const page = parsePage(searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;
  const db = createServiceClient();

  const { data, error, count } = await db
    .from("upstream_keys")
    .select(COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + PAGE_SIZE - 1)
    .returns<KeyRow[]>();

  if (error) return fail(error.message, 500);

  const total = count ?? 0;
  return NextResponse.json({
    ok: true,
    keys: data ?? [],
    page,
    pageSize: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("Request body must be JSON.", 400);
  }
  if (typeof body !== "object" || body === null) {
    return fail("Request body must be an object.", 400);
  }
  const record = body as Record<string, unknown>;

  const baseUrlRaw = typeof record.base_url === "string" ? record.base_url.trim() : "";
  const quotaRaw =
    typeof record.quota_check_url === "string" ? record.quota_check_url.trim() : "";
  const raw = typeof record.raw === "string" ? record.raw : "";

  if (!baseUrlRaw) return fail("base_url is required.", 400);
  const baseUrl = normalizeUrl(baseUrlRaw);
  if (!baseUrl) return fail("base_url must be an http(s) URL.", 400);

  let quotaCheckUrl: string | null = null;
  if (quotaRaw) {
    quotaCheckUrl = normalizeUrl(quotaRaw);
    if (!quotaCheckUrl) {
      return fail("quota_check_url must be an http(s) URL.", 400);
    }
  }

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return fail("raw contains no keys.", 400);

  const unique = Array.from(new Set(lines));
  const db = createServiceClient();

  const existing = new Set<string>();
  for (const chunk of chunks(unique, EXISTING_CHUNK)) {
    const { data, error } = await db
      .from("upstream_keys")
      .select("api_key")
      .in("api_key", chunk)
      .returns<{ api_key: string }[]>();
    if (error) return fail(error.message, 500);
    for (const row of data ?? []) existing.add(row.api_key);
  }

  const fresh = unique.filter((key) => !existing.has(key));
  const skipped = unique.length - fresh.length;

  if (fresh.length === 0) {
    return NextResponse.json({ ok: true, inserted: 0, skipped, keys: [] });
  }

  const inserted: KeyRow[] = [];
  for (const chunk of chunks(fresh, INSERT_CHUNK)) {
    const rows = chunk.map((apiKey) => ({
      label: tailOf(apiKey),
      base_url: baseUrl,
      api_key: apiKey,
      quota_check_url: quotaCheckUrl,
    }));
    const { data, error } = await db
      .from("upstream_keys")
      .insert(rows)
      .select(COLUMNS)
      .returns<KeyRow[]>();
    if (error) {
      return NextResponse.json(
        {
          ok: false,
          error: `${error.message} (${inserted.length} of ${fresh.length} inserted)`,
          inserted: inserted.length,
          skipped,
          keys: inserted,
        },
        { status: 500 },
      );
    }
    inserted.push(...(data ?? []));
  }

  return NextResponse.json({
    ok: true,
    inserted: inserted.length,
    skipped,
    keys: inserted,
  });
}
