import type { Metadata } from "next";
import Link from "next/link";
import { BarChart3, BookOpen } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { usdFromCredits } from "@/lib/models";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE, type Endpoint } from "@/lib/types";
import { Button, Card, CardHeader, Empty, Stat } from "@/components/ui";
import { UsageTable, type UsageRow } from "./usage-table";

export const metadata: Metadata = {
  title: "Usage",
  description: "Every gateway request, token count, charge and latency.",
};

export const dynamic = "force-dynamic";

interface UsageTotals {
  requests: number | string | null;
  errors: number | string | null;
  prompt_tokens: number | string | null;
  completion_tokens: number | string | null;
  credits_charged: number | string | null;
}

interface RawUsageRow {
  id: number;
  endpoint: Endpoint;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  credits_charged: number;
  status_code: number;
  latency_ms: number;
  created_at: string;
}

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 100_000);
}

function toNumber(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await requireUser();
  const params = await searchParams;
  const page = parsePage(params.page);

  const supabase = createServiceClient();
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const [rowsResult, totalsResult] = await Promise.all([
    supabase
      .from("usage_logs")
      .select(
        "id, endpoint, model, prompt_tokens, completion_tokens, credits_charged, status_code, latency_ms, created_at",
      )
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
    supabase.rpc("usage_stats", { p_user: userId, p_since: null }),
  ]);

  const rows = (rowsResult.data ?? []) as unknown as UsageRow[];
  const totals = ((totalsResult.data ?? []) as unknown as UsageTotals[])[0];
  const total = toNumber(totals?.requests);
  const errors = toNumber(totals?.errors);
  const promptTokens = toNumber(totals?.prompt_tokens);
  const completionTokens = toNumber(totals?.completion_tokens);
  const totalTokens = promptTokens + completionTokens;
  const creditsSpent = toNumber(totals?.credits_charged);
  const errorRate = total > 0 ? (errors / total) * 100 : 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const queryError = rowsResult.error ?? totalsResult.error;

  return (
    <div className="space-y-5">
      {queryError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load usage: {queryError.message}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Requests"
          value={total.toLocaleString("en-US")}
          hint="all-time gateway calls"
        />
        <Stat
          label="Tokens"
          value={totalTokens.toLocaleString("en-US")}
          hint={`${promptTokens.toLocaleString("en-US")} in / ${completionTokens.toLocaleString("en-US")} out`}
        />
        <Stat
          label="Credits spent"
          value={usdFromCredits(creditsSpent)}
          hint={`${creditsSpent.toLocaleString("en-US")} credits`}
        />
        <Stat
          label="Error rate"
          value={`${errorRate.toFixed(1)}%`}
          hint={`${errors.toLocaleString("en-US")} responses at 400 or above`}
          tone={errorRate >= 25 ? "bad" : errorRate >= 5 ? "warn" : "ok"}
        />
      </div>

      <Card>
        <CardHeader
          title="Request log"
          hint="Newest first. Select a row for request details, or filter the visible page."
          action={
            <Link
              href="/dashboard/quickstart"
              className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
            >
              <BookOpen size={13} />
              Quick start
            </Link>
          }
        />
        {total === 0 ? (
          <Empty
            title="No requests yet"
            hint="Gateway calls appear here once you send your first completion with an API key."
            action={
              <Link href="/dashboard/quickstart" className="inline-flex">
                <Button variant="primary" size="sm">
                  Read quick start
                </Button>
              </Link>
            }
          />
        ) : (
          <UsageTable rows={rows} page={page} pages={pages} total={total} />
        )}
      </Card>

      <div className="flex items-center gap-2 text-[11.5px] text-dim">
        <BarChart3 size={13} />
        Usage is metered per token. Credits are deducted from your balance as
        requests complete.
      </div>
    </div>
  );
}
