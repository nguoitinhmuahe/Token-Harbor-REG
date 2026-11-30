import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_AMOUNT = 1_000_000_000_000; // ±1e12 VND
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProfileRow {
  wallet_vnd: number;
  balance_credits: number;
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required.", 401);
  if (session.profile.is_banned || !(await isAdmin(session.userId))) return fail("Admin access required.", 403);
  return null;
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

/** Reads a whole-number VND delta from a number or numeric string. */
function readAmount(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export async function POST(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const userId =
    typeof body.user_id === "string" ? body.user_id.trim() : "";
  if (!UUID_RE.test(userId)) return fail("user_id must be a valid UUID.", 400);

  const amount = readAmount(body.amount);
  if (
    amount === null ||
    amount === 0 ||
    Math.abs(amount) > MAX_AMOUNT
  ) {
    return fail(
      "amount must be a non-zero whole number within +/- 1,000,000,000,000.",
      400,
    );
  }

  const db = createServiceClient();
  const { data: profile, error: readError } = await db
    .from("profiles")
    .select("wallet_vnd, balance_credits")
    .eq("id", userId)
    .maybeSingle<ProfileRow>();

  if (readError) return fail(readError.message, 500);
  if (!profile) return fail("User not found.", 404);

  const { data: wallet, error } = await db.rpc("admin_wallet_adjust", {
    p_user: userId,
    p_amount: amount,
  });
  if (error) return fail(error.message, 500);

  return NextResponse.json(
    {
      ok: true,
      wallet_vnd: wallet,
      balance_credits: profile.balance_credits,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
