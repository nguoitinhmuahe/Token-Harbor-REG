import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { env } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/server";
import { formatVnd } from "@/lib/vnd";
import { notifyAdmin } from "@/lib/webhook";

export const dynamic = "force-dynamic";

const MAX_ID = 36;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PurchaseRow {
  balance_credits: number;
  wallet_vnd: number;
  credits_added: number;
}

interface ProductRow {
  price_vnd: number;
}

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

async function shortfallMessage(
  userId: string,
  productId: string,
): Promise<string> {
  const db = createServiceClient();
  const [product, profile] = await Promise.all([
    db
      .from("products")
      .select("price_vnd")
      .eq("id", productId)
      .maybeSingle<ProductRow>(),
    db
      .from("profiles")
      .select("wallet_vnd, balance_credits")
      .eq("id", userId)
      .maybeSingle<ProfileRow>(),
  ]);

  const price = product.data?.price_vnd ?? 0;
  const wallet = profile.data?.wallet_vnd ?? 0;
  const missing = price - wallet;
  if (missing <= 0) return "Số dư ví không đủ cho đơn này.";
  return `Ví thiếu ${formatVnd(missing)}. Nạp thêm vào ví rồi thử lại.`;
}

export async function POST(req: Request): Promise<NextResponse> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const body = await bodyObject(req);
  if (!body) return fail("Invalid JSON body", 400);

  const productId = trimmedString(body.product_id, MAX_ID);
  if (!productId) return fail("product_id is required", 400);
  if (!UUID_RE.test(productId)) return fail("product_id is invalid", 400);

  const db = createServiceClient();
  const { data, error } = await db.rpc("purchase_product_atomic", {
    p_user: session.userId,
    p_product: productId,
  });

  if (error) {
    const message = error.message;
    if (message.includes("PRODUCT_NOT_FOUND")) {
      return fail("Sản phẩm không tồn tại hoặc đã ngừng bán.", 404);
    }
    if (message.includes("INSUFFICIENT_WALLET")) {
      return fail(await shortfallMessage(session.userId, productId), 402);
    }
    return fail(message, 500);
  }

  const rows = Array.isArray(data)
    ? (data as PurchaseRow[])
    : data
      ? [data as PurchaseRow]
      : [];
  let result = rows[0];

  if (!result) {
    const { data: profile } = await db
      .from("profiles")
      .select("wallet_vnd, balance_credits")
      .eq("id", session.userId)
      .maybeSingle<ProfileRow>();
    result = {
      balance_credits: profile?.balance_credits ?? 0,
      wallet_vnd: profile?.wallet_vnd ?? 0,
      credits_added: 0,
    };
  }

  const lines = [
    `Wallet purchase by ${session.email || session.userId}`,
    `Product: ${productId}`,
    `Credits added: ${result.credits_added}`,
    `Wallet balance: ${result.wallet_vnd}`,
    `Buyer: ${env.publicSiteUrl}/admin/orders`,
  ];
  await notifyAdmin(lines.join("\n"));

  return NextResponse.json(
    {
      ok: true,
      balance_credits: result.balance_credits,
      wallet_vnd: result.wallet_vnd,
      credits_added: result.credits_added,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
