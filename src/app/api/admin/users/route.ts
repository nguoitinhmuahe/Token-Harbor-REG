import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";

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

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function GET(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  const page = pageOf(req);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  let query = db
    .from("profiles")
    .select("id, email, role, balance_credits, is_banned, created_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (q) query = query.ilike("email", `%${escapeLike(q)}%`);

  const { data, error, count } = await query;
  if (error) return deny(500, error.message);

  const total = count ?? 0;
  return NextResponse.json({
    ok: true,
    users: data ?? [],
    page,
    page_size: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}
