import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import type { Profile } from "@/lib/types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deny(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return deny(401, "Unauthorized");
  if (!(await isAdmin(session.userId))) return deny(403, "Forbidden");
  return null;
}

interface ActionBody {
  action?: unknown;
  amount?: unknown;
}

type ProfileRow = Pick<Profile, "id" | "balance_credits" | "is_banned">;

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return deny(404, "User not found");

  let body: ActionBody;
  try {
    body = (await req.json()) as ActionBody;
  } catch {
    return deny(400, "Invalid JSON body");
  }

  const db = createServiceClient();
  const { data: profile, error: fetchError } = await db
    .from("profiles")
    .select("id, balance_credits, is_banned")
    .eq("id", id)
    .maybeSingle<ProfileRow>();

  if (fetchError) return deny(500, fetchError.message);
  if (!profile) return deny(404, "User not found");

  if (body.action === "credits") {
    const amount = typeof body.amount === "number" ? body.amount : Number(body.amount);
    if (!Number.isSafeInteger(amount) || amount === 0) {
      return deny(400, "amount must be a non-zero integer");
    }
    if (Math.abs(amount) > 1_000_000_000) {
      return deny(400, "amount must be within ±1,000,000,000 credits");
    }

    const { data, error } = await db.rpc("admin_adjust_credits", {
      p_user: id,
      p_amount: amount,
    });

    if (error) return deny(500, error.message);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return deny(404, "User not found");

    return NextResponse.json({
      ok: true,
      balance_credits: row.balance_credits,
      delta: row.delta,
    });
  }

  if (body.action === "ban" || body.action === "unban") {
    const isBanned = body.action === "ban";
    if (profile.is_banned === isBanned) {
      return NextResponse.json({ ok: true, is_banned: isBanned });
    }

    const { error } = await db
      .from("profiles")
      .update({ is_banned: isBanned })
      .eq("id", id);

    if (error) return deny(500, error.message);
    return NextResponse.json({ ok: true, is_banned: isBanned });
  }

  return deny(400, "action must be 'credits', 'ban' or 'unban'");
}
