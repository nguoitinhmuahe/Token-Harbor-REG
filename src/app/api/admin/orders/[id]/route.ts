import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { notifyAdmin } from "@/lib/webhook";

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
}

interface OrderRow {
  id: string;
  user_id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  profiles: { email: string } | { email: string }[] | null;
}

function emailOf(row: OrderRow): string {
  const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
  return profile?.email ?? row.user_id;
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return deny(404, "Order not found");

  let body: ActionBody;
  try {
    body = (await req.json()) as ActionBody;
  } catch {
    return deny(400, "Invalid JSON body");
  }

  const action = body.action;
  if (action !== "approve" && action !== "reject") {
    return deny(400, "action must be 'approve' or 'reject'");
  }

  const db = createServiceClient();
  const { data: order, error: fetchError } = await db
    .from("orders")
    .select("id, user_id, package_name, amount_display, credits, status, profiles(email)")
    .eq("id", id)
    .maybeSingle<OrderRow & { status: string }>();

  if (fetchError) return deny(500, fetchError.message);
  if (!order) return deny(404, "Order not found");
  if (order.status !== "pending") return deny(409, "ORDER_NOT_PENDING");

  if (action === "approve") {
    const { data, error } = await db.rpc("approve_order_atomic", {
      p_order_id: id,
    });
    if (error) {
      if (error.message.includes("ORDER_NOT_PENDING")) {
        return deny(409, "ORDER_NOT_PENDING");
      }
      return deny(500, error.message);
    }

    await notifyAdmin(
      `Order approved: ${order.package_name} (${order.amount_display}, ${order.credits} credits) for ${emailOf(order)}`,
    );

    return NextResponse.json({ ok: true, status: "approved", balance: Number(data ?? 0) });
  }

  const { data: updated, error } = await db
    .from("orders")
    .update({ status: "rejected" })
    .eq("id", id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();

  if (error) return deny(500, error.message);
  if (!updated) return deny(409, "ORDER_NOT_PENDING");

  await notifyAdmin(
    `Order rejected: ${order.package_name} (${order.amount_display}) for ${emailOf(order)}`,
  );

  return NextResponse.json({ ok: true, status: "rejected" });
}
