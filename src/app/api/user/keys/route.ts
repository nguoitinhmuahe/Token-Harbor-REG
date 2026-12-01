import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import { generateApiKey } from "@/lib/crypto";
import { cors } from "@/lib/http";
import { PAGE_SIZE } from "@/lib/types";
import type { ApiKey } from "@/lib/types";

const LIST_COLUMNS =
  "id, name, key_display, quota_limit, credits_used, rpm_limit, is_active, last_used_at, created_at";

export const dynamic = "force-dynamic";

function ok(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json({ ok: true, ...body }, { status });
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

function parsePage(value: string | null): number {
  const parsed = Number.parseInt(value ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function parseBody(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export async function GET(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const supabase = await createSupabaseServer();
  const url = new URL(req.url);
  const page = parsePage(url.searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const { data, error, count } = await supabase
    .from("api_keys")
    .select(LIST_COLUMNS, { count: "exact" })
    .eq("user_id", session.userId)
    .order("created_at", { ascending: false })
    .range(from, to);

  if (error) return fail(error.message, 500);

  const keys = (data ?? []) as Pick<
    ApiKey,
    | "id"
    | "name"
    | "key_display"
    | "quota_limit"
    | "credits_used"
    | "rpm_limit"
    | "is_active"
    | "last_used_at"
    | "created_at"
  >[];

  const total = count ?? 0;

  return ok({
    keys,
    total,
    page,
    pageSize: PAGE_SIZE,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("Body must be valid JSON.", 400);
  }

  const body = parseBody(raw);
  if (!body) return fail("Body must be a JSON object.", 400);

  const nameRaw = body.name;
  if (typeof nameRaw !== "string") return fail("Name is required.", 400);
  const name = nameRaw.trim();
  if (name.length < 1 || name.length > 60) {
    return fail("Name must be between 1 and 60 characters.", 400);
  }

  let rpmLimit = 30;
  if (body.rpm_limit !== undefined && body.rpm_limit !== null) {
    if (
      typeof body.rpm_limit !== "number" ||
      !Number.isInteger(body.rpm_limit) ||
      body.rpm_limit < 1 ||
      body.rpm_limit > 600
    ) {
      return fail("rpm_limit must be an integer between 1 and 600.", 400);
    }
    rpmLimit = body.rpm_limit;
  }

  let quotaLimit: number | null = null;
  if (body.quota_limit !== undefined && body.quota_limit !== null) {
    if (
      typeof body.quota_limit !== "number" ||
      !Number.isInteger(body.quota_limit) ||
      body.quota_limit < 1 ||
      body.quota_limit > Number.MAX_SAFE_INTEGER
    ) {
      return fail("quota_limit must be a positive integer or null.", 400);
    }
    quotaLimit = body.quota_limit;
  }

  const generated = await generateApiKey();

  const { data, error } = await createServiceClient()
    .from("api_keys")
    .insert({
      user_id: session.userId,
      name,
      key_hash: generated.hash,
      key_display: generated.display,
      quota_limit: quotaLimit,
      rpm_limit: rpmLimit,
    })
    .select(
      "id, name, key_display, quota_limit, credits_used, rpm_limit, is_active, last_used_at, created_at",
    )
    .maybeSingle<
      Pick<
        ApiKey,
        | "id"
        | "name"
        | "key_display"
        | "quota_limit"
        | "credits_used"
        | "rpm_limit"
        | "is_active"
        | "last_used_at"
        | "created_at"
      >
    >();

  if (error || !data) {
    return fail(error?.message ?? "Could not create the key.", 500);
  }

  // The full key is returned exactly once; only a hash is stored.
  return ok({ key: generated.key, display: generated.display, apiKey: data }, 201);
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: { ...cors(), "Access-Control-Allow-Methods": "GET, POST, OPTIONS" },
  });
}
