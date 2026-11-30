import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import type { OrderStatus } from "@/lib/types";

const STATUSES: OrderStatus[] = ["pending", "approved", "rejected"];

function deny(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return deny(401, "Unauthorized");
  if (!(await isAdmin(session.userId))) return deny(403, "Forbidden");
  return null;
}

function pageOf(req: Request): number {
  const raw = Number(new URL(req.url).searchParams.get("page") ?? "1");
  return Number.isInteger(raw) && raw > 0 ? raw : 1;
}

export async function GET(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status");
  if (statusParam !== null && !STATUSES.includes(statusParam as OrderStatus)) {
    return deny(400, "Invalid status filter");
  }

  const page = pageOf(req);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  let query = db
    .from("orders")
    .select("*, profiles(email)", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (statusParam !== null) query = query.eq("status", statusParam);

  const { data, error, count } = await query;
  if (error) return deny(500, error.message);

  const total = count ?? 0;
  return NextResponse.json({
    ok: true,
    orders: data ?? [],
    page,
    page_size: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}
