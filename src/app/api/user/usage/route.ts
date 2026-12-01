import { NextResponse } from "next/server";
import { getSessionProfile } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { PAGE_SIZE, type Endpoint } from "@/lib/types";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

interface UsageRow {
  id: number;
  endpoint: Endpoint;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  credits_charged: number;
  status_code: number;
  latency_ms: number;
  created_at: string;
  api_key_id: string | null;
}

interface UsageItem {
  id: number;
  endpoint: Endpoint;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  credits_charged: number;
  status_code: number;
  latency_ms: number;
  created_at: string;
  key_display: string | null;
}

interface UsageAggregate {
  requests: number | string | null;
  total_tokens: number | string | null;
  credits_charged: number | string | null;
}

interface KeyDisplay {
  id: string;
  key_display: string;
}

function fail(message: string, status: number): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status, headers: NO_STORE });
}

function toNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function pageFromParam(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 100_000);
}

export async function GET(req: Request): Promise<NextResponse> {
  const url = new URL(req.url);
  const page = pageFromParam(url.searchParams.get("page"));

  const session = await getSessionProfile();
  if (!session) return fail("Sign in required", 401);
  if (session.profile.is_banned) return fail("Account is banned", 403);

  const supabase = await createSupabaseServer();

  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const { data: rawRows, error: rowsError } = await supabase
    .from("usage_logs")
    .select(
      "id, endpoint, model, prompt_tokens, completion_tokens, credits_charged, status_code, latency_ms, created_at, api_key_id",
    )
    .eq("user_id", session.userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);

  if (rowsError) return fail(rowsError.message, 500);

  const rows = (rawRows ?? []) as unknown as UsageRow[];

  const { data: aggregateRows, error: aggregateError } = await supabase.rpc(
    "usage_stats",
    { p_user: session.userId, p_since: null },
  );

  if (aggregateError) return fail(aggregateError.message, 500);

  const aggregate = ((aggregateRows ?? []) as unknown as UsageAggregate[])[0];
  const total = toNumber(aggregate?.requests);
  const totalTokens = toNumber(aggregate?.total_tokens);
  const totalCredits = toNumber(aggregate?.credits_charged);

  const keyIds = Array.from(
    new Set(
      rows
        .map((row) => row.api_key_id)
        .filter((id): id is string => id !== null),
    ),
  );

  const keyDisplays = new Map<string, string>();
  if (keyIds.length > 0) {
    const { data: keyRows, error: keyError } = await supabase
      .from("api_keys")
      .select("id, key_display")
      .in("id", keyIds);
    if (keyError) return fail(keyError.message, 500);
    for (const key of (keyRows ?? []) as unknown as KeyDisplay[]) {
      keyDisplays.set(key.id, key.key_display);
    }
  }

  const logs: UsageItem[] = rows.map((row) => ({
    id: row.id,
    endpoint: row.endpoint,
    model: row.model,
    prompt_tokens: row.prompt_tokens,
    completion_tokens: row.completion_tokens,
    credits_charged: row.credits_charged,
    status_code: row.status_code,
    latency_ms: row.latency_ms,
    created_at: row.created_at,
    key_display: row.api_key_id ? (keyDisplays.get(row.api_key_id) ?? null) : null,
  }));

  return NextResponse.json(
    {
      ok: true,
      page,
      page_size: PAGE_SIZE,
      total,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      totals: {
        count: total,
        total_tokens: totalTokens,
        credits_charged: totalCredits,
      },
      logs,
    },
    { headers: NO_STORE },
  );
}
