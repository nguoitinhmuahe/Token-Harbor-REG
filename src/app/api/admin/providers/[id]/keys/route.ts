import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_KEYS = 500;
const MIN_KEY_LEN = 3;
const MAX_KEY_LEN = 512;
const MAX_LABEL = 100;
const EXISTING_CHUNK = 100;
const UPSERT_CHUNK = 200;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface ProviderBase {
  id: string;
  base_url: string;
}

interface ExistingRow {
  api_key: string;
}

interface UpsertRow {
  api_key: string;
  label: string;
  base_url: string;
  provider_id: string;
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

function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.hash = "";
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.origin}${path}${url.search}`;
  } catch {
    return null;
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function tailOf(key: string): string {
  return key.slice(-8);
}

export async function POST(
  req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid provider id.", 400);

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  if (!Array.isArray(body.keys)) return fail("keys must be an array.", 400);
  if (body.keys.length > MAX_KEYS) {
    return fail(`At most ${MAX_KEYS} keys per call.`, 400);
  }

  const keys: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.keys.length; i += 1) {
    const entry = body.keys[i];
    if (typeof entry !== "string") {
      return fail(`keys[${i}] must be a string.`, 400);
    }
    const key = entry.trim();
    if (key.length === 0) continue;
    if (key.length < MIN_KEY_LEN || key.length > MAX_KEY_LEN) {
      return fail(`keys[${i}] must be ${MIN_KEY_LEN}..${MAX_KEY_LEN} characters.`, 400);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  if (keys.length === 0) return fail("No usable keys supplied.", 400);

  let prefix = "";
  if (body.label !== undefined && body.label !== null) {
    if (typeof body.label !== "string") return fail("label must be a string.", 400);
    prefix = body.label.trim().slice(0, MAX_LABEL);
  }

  const db = createServiceClient();
  const { data: provider, error: providerError } = await db
    .from("providers")
    .select("id, base_url")
    .eq("id", id)
    .maybeSingle<ProviderBase>();

  if (providerError) return fail(providerError.message, 500);
  if (!provider) return fail("Provider not found.", 404);

  let baseUrl = provider.base_url;
  if (body.base_url !== undefined && body.base_url !== null) {
    if (typeof body.base_url !== "string") {
      return fail("base_url must be a string.", 400);
    }
    const supplied = body.base_url.trim();
    if (supplied.length > 0) {
      const normalized = normalizeUrl(supplied);
      if (!normalized) return fail("base_url must be an http(s) URL.", 400);
      baseUrl = normalized;
    }
  }

  const existing = new Set<string>();
  for (const chunk of chunks(keys, EXISTING_CHUNK)) {
    const { data, error } = await db
      .from("upstream_keys")
      .select("api_key")
      .in("api_key", chunk)
      .returns<ExistingRow[]>();
    if (error) return fail(error.message, 500);
    for (const row of data ?? []) existing.add(row.api_key);
  }

  // is_active and status are deliberately absent: the upsert refreshes the
  // label/base URL/provider of a re-sent key without re-enabling a disabled one
  // or resetting its health.
  const rows: UpsertRow[] = keys.map((apiKey) => ({
    api_key: apiKey,
    label: prefix ? `${prefix} ${tailOf(apiKey)}`.slice(0, MAX_LABEL) : tailOf(apiKey),
    base_url: baseUrl,
    provider_id: provider.id,
  }));

  const written: string[] = [];
  let failed = 0;
  for (const chunk of chunks(rows, UPSERT_CHUNK)) {
    const { data, error } = await db
      .from("upstream_keys")
      .upsert(chunk, { onConflict: "api_key", ignoreDuplicates: false })
      .select("api_key")
      .returns<ExistingRow[]>();
    if (error) {
      failed += chunk.length;
      continue;
    }
    for (const row of data ?? []) written.push(row.api_key);
  }

  const updated = written.filter((key) => existing.has(key)).length;
  const inserted = written.length - updated;

  if (written.length === 0 && failed > 0) {
    return ok({ ok: false, error: "No rows were written.", inserted, updated, failed }, 500);
  }

  return ok({ ok: true, inserted, updated, failed });
}
