import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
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

const STATUSES: readonly UpstreamStatus[] = [
  "healthy",
  "cooldown",
  "exhausted",
  "invalid",
];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

interface RouteContext {
  params: Promise<{ id: string }>;
}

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

function isStatus(value: unknown): value is UpstreamStatus {
  return typeof value === "string" && STATUSES.includes(value as UpstreamStatus);
}

export async function PATCH(
  req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid upstream key id.", 400);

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

  const patch: {
    is_active?: boolean;
    status?: UpstreamStatus;
    cooldown_until?: string | null;
  } = {};

  if ("is_active" in record) {
    if (typeof record.is_active !== "boolean") {
      return fail("is_active must be a boolean.", 400);
    }
    patch.is_active = record.is_active;
  }

  if ("status" in record) {
    if (!isStatus(record.status)) {
      return fail(`status must be one of: ${STATUSES.join(", ")}.`, 400);
    }
    patch.status = record.status;
    if (record.status !== "cooldown") patch.cooldown_until = null;
  }

  if (Object.keys(patch).length === 0) {
    return fail("Nothing to update. Send is_active and/or status.", 400);
  }

  const db = createServiceClient();
  const { data, error } = await db
    .from("upstream_keys")
    .update(patch)
    .eq("id", id)
    .select(COLUMNS)
    .maybeSingle<KeyRow>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Upstream key not found.", 404);

  return NextResponse.json({ ok: true, key: data });
}

export async function DELETE(
  _req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid upstream key id.", 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("upstream_keys")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Upstream key not found.", 404);

  return NextResponse.json({ ok: true, id: data.id });
}
