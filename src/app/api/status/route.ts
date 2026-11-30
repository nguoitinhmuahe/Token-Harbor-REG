import { NextResponse } from "next/server";
import { publicModels } from "@/lib/models";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const SUCCESS_TARGET = 0.95;

const CACHE = "public, s-maxage=60, stale-while-revalidate=120";

interface UsageStats {
  requests: number | string | null;
  errors: number | string | null;
  avg_latency: number | string | null;
}

function toNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export async function GET(): Promise<NextResponse> {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const db = createServiceClient();

  const [statsResult, models] = await Promise.all([
    db.rpc("usage_stats", { p_user: null, p_since: since }),
    publicModels(),
  ]);

  const stats = ((statsResult.data ?? []) as unknown as UsageStats[])[0];
  const total = toNumber(stats?.requests);
  const errors = Math.min(toNumber(stats?.errors), total);
  const successRate = total > 0 ? (total - errors) / total : 1;
  const avgLatency = Math.round(toNumber(stats?.avg_latency));
  const healthy = statsResult.error === null;

  const body = {
    operational: healthy && successRate >= SUCCESS_TARGET,
    successRate: Math.round(successRate * 1000) / 10,
    avgLatency,
    models: models.length,
    uptimeWindow: "24h" as const,
  };

  return NextResponse.json(body, { headers: { "Cache-Control": CACHE } });
}
