import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import {
  MODEL_COLUMNS,
  bodyObject,
  fail,
  isDuplicate,
  ok,
  validateModel,
} from "./shared";

export const dynamic = "force-dynamic";

function parsePage(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return 1;
  return Math.min(n, 100_000);
}

export async function GET(req: Request): Promise<NextResponse> {
  await requireAdmin();

  const page = parsePage(new URL(req.url).searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;

  const db = createServiceClient();
  const { data, error, count } = await db
    .from("models")
    .select(MODEL_COLUMNS, { count: "exact" })
    .order("sort", { ascending: true })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + PAGE_SIZE - 1);

  if (error) return fail(error.message, 500);

  const total = count ?? 0;
  return ok({
    models: data ?? [],
    page,
    pageSize: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  await requireAdmin();

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const parsed = await validateModel(body);
  if (!parsed.ok) return fail(parsed.error, 400);

  const db = createServiceClient();
  const { data, error } = await db
    .from("models")
    .insert(parsed.value)
    .select(MODEL_COLUMNS)
    .single();

  if (error) {
    if (isDuplicate(error)) {
      return fail(`alias "${parsed.value.alias}" is already taken.`, 409);
    }
    return fail(error.message, 500);
  }

  return ok({ model: data }, 201);
}
