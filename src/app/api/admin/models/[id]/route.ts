import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import {
  MODEL_COLUMNS,
  UUID_RE,
  bodyObject,
  fail,
  isDuplicate,
  ok,
  validateModel,
} from "../shared";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface ExistingModel {
  id: string;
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

const EXISTING_COLUMNS =
  "id, alias, name, provider_id, upstream_key_id, upstream_model, context_window, price_in_per_mtok, price_out_per_mtok, is_active, sort";

export async function GET(
  _req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  await requireAdmin();

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid model id.", 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("models")
    .select(MODEL_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Model not found.", 404);

  return ok({ model: data });
}

export async function PATCH(
  req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  await requireAdmin();

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid model id.", 400);

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const db = createServiceClient();
  const { data: existing, error: readError } = await db
    .from("models")
    .select(EXISTING_COLUMNS)
    .eq("id", id)
    .maybeSingle<ExistingModel>();

  if (readError) return fail(readError.message, 500);
  if (!existing) return fail("Model not found.", 404);

  const merged: Record<string, unknown> = { ...existing };
  for (const key of Object.keys(existing)) {
    if (key in body) merged[key] = body[key];
  }

  const parsed = await validateModel(merged);
  if (!parsed.ok) return fail(parsed.error, 400);

  const { data, error } = await db
    .from("models")
    .update(parsed.value)
    .eq("id", id)
    .select(MODEL_COLUMNS)
    .maybeSingle();

  if (error) {
    if (isDuplicate(error)) {
      return fail(`alias "${parsed.value.alias}" is already taken.`, 409);
    }
    return fail(error.message, 500);
  }
  if (!data) return fail("Model not found.", 404);

  return ok({ model: data });
}

export async function DELETE(
  _req: Request,
  context: RouteContext,
): Promise<NextResponse> {
  await requireAdmin();

  const { id } = await context.params;
  if (!UUID_RE.test(id)) return fail("Invalid model id.", 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("models")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Model not found.", 404);

  return ok({ id: data.id });
}
