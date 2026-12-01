import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RETENTION_DAYS = 30;

function safeEqual(a: string, b: string): boolean {
  // Hash both sides first so the compare is always over two 32-byte digests:
  // no length-dependent early return can leak the secret's length.
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

function authorized(req: Request): boolean {
  const secret = env.cronSecret;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) return false;
  return safeEqual(header.slice(7).trim(), secret);
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!authorized(req)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const db = createServiceClient();

  const { error: pingError } = await db
    .from("settings")
    .select("key")
    .limit(1);

  if (pingError) {
    return NextResponse.json(
      { ok: false, error: "database unreachable", pruned: 0, ping: false },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { data: pruned, error: pruneError } = await db.rpc(
    "prune_old_usage_logs",
    { p_days: RETENTION_DAYS },
  );

  if (pruneError) {
    return NextResponse.json(
      { ok: false, error: pruneError.message, pruned: 0, ping: true },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    { ok: true, pruned: Number(pruned ?? 0), ping: true },
    { headers: { "Cache-Control": "no-store" } },
  );
}
