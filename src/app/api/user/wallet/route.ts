import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const ORDER_COLUMNS =
  "id, package_name, amount_display, credits, payment_method, status, created_at";

const RECENT_ORDERS = 20;

interface ProfileBalances {
  wallet_vnd: number;
  balance_credits: number;
}

interface WalletOrder {
  id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  payment_method: string;
  status: string;
  created_at: string;
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export async function GET(): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const db = createServiceClient();
  const [profileResult, ordersResult] = await Promise.all([
    db
      .from("profiles")
      .select("wallet_vnd, balance_credits")
      .eq("id", session.userId)
      .maybeSingle<ProfileBalances>(),
    db
      .from("orders")
      .select(ORDER_COLUMNS)
      .eq("user_id", session.userId)
      .order("created_at", { ascending: false })
      .limit(RECENT_ORDERS)
      .returns<WalletOrder[]>(),
  ]);

  if (profileResult.error) return fail(profileResult.error.message, 500);
  if (ordersResult.error) return fail(ordersResult.error.message, 500);

  return NextResponse.json(
    {
      ok: true,
      wallet_vnd: profileResult.data?.wallet_vnd ?? 0,
      balance_credits: profileResult.data?.balance_credits ?? 0,
      orders: ordersResult.data ?? [],
    },
    { headers: { "cache-control": "no-store" } },
  );
}
