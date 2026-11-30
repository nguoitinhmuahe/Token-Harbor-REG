import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { newRedemptionCode } from "@/lib/crypto";
import { PAGE_SIZE } from "@/lib/types";

const MAX_COUNT = 50;
const INSERT_ATTEMPTS = 5;

function deny(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status, headers: { "cache-control": "no-store" } });
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return deny(401, "Unauthorized");
  if (session.profile.is_banned || !(await isAdmin(session.userId))) return deny(403, "Forbidden");
  return null;
}

function pageOf(req: Request): number {
  const raw = Number(new URL(req.url).searchParams.get("page") ?? "1");
  return Number.isInteger(raw) && raw > 0 ? raw : 1;
}

function intIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

interface CreateBody {
  kind?: unknown;
  count?: unknown;
  credits?: unknown;
  max_uses?: unknown;
}

async function uniqueCodes(count: number): Promise<string[]> {
  const db = createServiceClient();
  const chosen = new Set<string>();

  for (let round = 0; round < 20 && chosen.size < count; round += 1) {
    const candidates = new Set<string>();
    while (candidates.size < count - chosen.size) {
      candidates.add(newRedemptionCode());
    }
    const list = [...candidates];
    const { data, error } = await db
      .from("redemption_codes")
      .select("code")
      .in("code", list);
    if (error) throw new Error(error.message);

    const taken = new Set((data ?? []).map((row) => String(row.code)));
    for (const candidate of list) {
      if (!taken.has(candidate)) chosen.add(candidate);
    }
  }

  if (chosen.size < count) throw new Error("Could not generate unique codes");
  return [...chosen];
}

export async function POST(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  let body: CreateBody;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return deny(400, "Invalid JSON body");
    body = parsed as CreateBody;
  } catch {
    return deny(400, "Invalid JSON body");
  }

  const kind = body.kind === undefined ? "credits" : body.kind;
  if (kind !== "credits" && kind !== "wallet") return deny(400, "kind must be credits or wallet");

  const count = intIn(body.count, 1, MAX_COUNT);
  if (count === null) return deny(400, `count must be an integer 1..${MAX_COUNT}`);

  const credits = intIn(body.credits, 1, Number.MAX_SAFE_INTEGER);
  if (credits === null) return deny(400, "credits must be an integer >= 1");

  const maxUses =
    body.max_uses === undefined ? 1 : intIn(body.max_uses, 1, 1_000_000);
  if (maxUses === null) return deny(400, "max_uses must be an integer >= 1");

  const db = createServiceClient();

  for (let attempt = 0; attempt < INSERT_ATTEMPTS; attempt += 1) {
    let codes: string[];
    try {
      codes = await uniqueCodes(count);
    } catch (err) {
      return deny(500, err instanceof Error ? err.message : "Code generation failed");
    }

    const { data, error } = await db
      .from("redemption_codes")
      .insert(
        codes.map((code) => ({
          code,
          kind,
          credits,
          max_uses: maxUses,
        })),
      )
      .select("id, code, kind, credits, max_uses, used_count, expires_at, created_at");

    if (!error) {
      return NextResponse.json({ ok: true, codes: data ?? [] }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (error.code !== "23505") return deny(500, error.message);
  }

  return deny(500, "Could not generate unique codes");
}

export async function GET(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const page = pageOf(req);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  const { data, error, count } = await db
    .from("redemption_codes")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (error) return deny(500, error.message);

  const total = count ?? 0;
  return NextResponse.json({
    ok: true,
    codes: data ?? [],
    page,
    page_size: PAGE_SIZE,
    total,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  }, { headers: { "cache-control": "no-store" } });
}
