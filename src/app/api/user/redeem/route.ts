import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CODE = 64;

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function codeError(message: string): { error: string; status: number } | null {
  if (message.includes("CODE_NOT_FOUND")) {
    return { error: "Code not found", status: 400 };
  }
  if (message.includes("CODE_EXPIRED")) {
    return { error: "Code has expired", status: 400 };
  }
  if (message.includes("CODE_EXHAUSTED")) {
    return { error: "Code has been fully redeemed", status: 400 };
  }
  return null;
}

export async function POST(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  if (!body) return fail("Invalid JSON body", 400);

  const raw = body.code;
  if (typeof raw !== "string") return fail("code is required", 400);
  const code = raw.trim().toUpperCase();
  if (!code) return fail("code is required", 400);
  if (code.length > MAX_CODE) return fail("code is too long", 400);

  const db = createServiceClient();
  const { data: issued, error: lookupError } = await db
    .from("redemption_codes")
    .select("kind")
    .eq("code", code)
    .maybeSingle<{ kind: "wallet" | "credits" }>();
  if (lookupError) return fail(lookupError.message, 500);
  if (!issued) return fail("Code not found", 400);
  const kind = issued.kind;
  const { data, error } = await db.rpc("redeem_code_atomic", {
    p_user_id: session.userId,
    p_code: code,
  });

  if (error) {
    const mapped = codeError(error.message);
    if (mapped) return fail(mapped.error, mapped.status);
    return fail(error.message, 500);
  }

  // The RPC returns the balance of the code's kind, not always usage credits.
  const balance = typeof data === "number" && Number.isFinite(data) ? data : null;

  return NextResponse.json(
    {
      ok: true,
      kind,
      balance,
      ...(kind === "wallet" ? { wallet_vnd: balance } : { balance_credits: balance }),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
