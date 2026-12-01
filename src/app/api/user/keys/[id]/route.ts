import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { cors } from "@/lib/http";
import type { ApiKey } from "@/lib/types";

const ROW_COLUMNS =
  "id, name, key_display, quota_limit, credits_used, rpm_limit, is_active, last_used_at, created_at";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type KeyRow = Pick<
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
>;

export const dynamic = "force-dynamic";

function ok(body: Record<string, unknown>): NextResponse {
  return NextResponse.json({ ok: true, ...body });
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

function parseBody(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(
  req: Request,
  ctx: RouteContext,
): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Invalid key id.", 400);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("Body must be valid JSON.", 400);
  }

  const body = parseBody(raw);
  if (!body) return fail("Body must be a JSON object.", 400);

  const patch: Record<string, unknown> = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string") return fail("Name must be a string.", 400);
    const name = body.name.trim();
    if (name.length < 1 || name.length > 60) {
      return fail("Name must be between 1 and 60 characters.", 400);
    }
    patch.name = name;
  }

  if (body.rpm_limit !== undefined) {
    if (
      typeof body.rpm_limit !== "number" ||
      !Number.isInteger(body.rpm_limit) ||
      body.rpm_limit < 1 ||
      body.rpm_limit > 600
    ) {
      return fail("rpm_limit must be an integer between 1 and 600.", 400);
    }
    patch.rpm_limit = body.rpm_limit;
  }

  if (body.quota_limit !== undefined) {
    if (body.quota_limit === null) {
      patch.quota_limit = null;
    } else if (
      typeof body.quota_limit !== "number" ||
      !Number.isInteger(body.quota_limit) ||
      body.quota_limit < 1 ||
      body.quota_limit > Number.MAX_SAFE_INTEGER
    ) {
      return fail("quota_limit must be a positive integer or null.", 400);
    } else {
      patch.quota_limit = body.quota_limit;
    }
  }

  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") {
      return fail("is_active must be a boolean.", 400);
    }
    patch.is_active = body.is_active;
  }

  if (Object.keys(patch).length === 0) {
    return fail("No fields to update.", 400);
  }

  const { data, error } = await createServiceClient()
    .from("api_keys")
    .update(patch)
    .eq("id", id)
    .eq("user_id", session.userId)
    .select(ROW_COLUMNS)
    .maybeSingle<KeyRow>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("API key not found.", 404);

  return ok({ apiKey: data });
}

export async function DELETE(
  _req: Request,
  ctx: RouteContext,
): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Invalid key id.", 400);

  const { data, error } = await createServiceClient()
    .from("api_keys")
    .delete()
    .eq("id", id)
    .eq("user_id", session.userId)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("API key not found.", 404);

  return ok({ id: data.id });
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...cors(),
      "Access-Control-Allow-Methods": "PATCH, DELETE, OPTIONS",
    },
  });
}
