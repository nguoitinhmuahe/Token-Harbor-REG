import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { env } from "@/lib/env";
import { PAGE_SIZE, type Order } from "@/lib/types";
import { packageById } from "@/lib/packages";
import { createServiceClient } from "@/lib/supabase/server";
import { notifyAdmin } from "@/lib/webhook";

export const dynamic = "force-dynamic";

const MAX_METHOD = 40;
const MAX_REF = 120;

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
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

function trimmedString(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function parsePage(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return 1;
  return Math.min(n, 100_000);
}

export async function GET(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const page = parsePage(new URL(req.url).searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  const { data, error, count } = await db
    .from("orders")
    .select(
      "id, user_id, package_name, amount_display, credits, payment_method, transaction_ref, status, created_at, updated_at",
      { count: "exact" },
    )
    .eq("user_id", session.userId)
    .order("created_at", { ascending: false })
    .range(from, to)
    .returns<Order[]>();

  if (error) return fail(error.message, 500);

  const total = count ?? 0;
  return NextResponse.json(
    {
      ok: true,
      orders: data ?? [],
      page,
      pageSize: PAGE_SIZE,
      total,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function POST(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const body = await bodyObject(req);
  if (!body) return fail("Invalid JSON body", 400);

  const packageId = trimmedString(body.package_id, 64);
  if (!packageId) return fail("package_id is required", 400);

  const pkg = packageById(packageId);
  if (!pkg) return fail("Unknown package", 400);

  const paymentMethod = trimmedString(body.payment_method, MAX_METHOD);
  if (!paymentMethod) return fail("payment_method is required", 400);

  const rawRef = body.transaction_ref;
  if (rawRef !== undefined && rawRef !== null && typeof rawRef !== "string") {
    return fail("transaction_ref must be a string", 400);
  }
  const transactionRef = trimmedString(rawRef, MAX_REF) || null;

  const db = createServiceClient();

  if (transactionRef) {
    const { data: duplicate, error: duplicateError } = await db
      .from("orders")
      .select("id")
      .eq("user_id", session.userId)
      .eq("transaction_ref", transactionRef)
      .neq("status", "rejected")
      .limit(1)
      .maybeSingle<{ id: string }>();

    if (duplicateError) return fail(duplicateError.message, 500);
    if (duplicate) {
      return fail("This transaction reference was already submitted", 409);
    }
  }

  const { data: order, error } = await db
    .from("orders")
    .insert({
      user_id: session.userId,
      package_name: pkg.name,
      amount_display: pkg.price,
      credits: pkg.credits,
      payment_method: paymentMethod,
      transaction_ref: transactionRef,
      status: "pending",
    })
    .select(
      "id, user_id, package_name, amount_display, credits, payment_method, transaction_ref, status, created_at, updated_at",
    )
    .single<Order>();

  // The pre-check races: two concurrent posts can both pass it, and the loser
  // trips the per-user unique index. That is the same 409, not a 500.
  if (error) {
    if (error.code === "23505") {
      return fail("This transaction reference was already submitted", 409);
    }
    return fail(error.message, 500);
  }

  const lines = [
    `New order ${order.id}`,
    `Buyer: ${session.email || session.userId}`,
    `Package: ${pkg.name} (${pkg.price}) — ${pkg.credits} credits`,
    `Method: ${paymentMethod}`,
    `Ref: ${transactionRef ?? "(none)"}`,
    `Review: ${env.publicSiteUrl}/admin`,
  ];
  await notifyAdmin(lines.join("\n"));

  return NextResponse.json(
    { ok: true, order },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
