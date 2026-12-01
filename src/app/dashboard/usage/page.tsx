import type { Metadata } from "next";
import Link from "next/link";
import { BarChart3, BookOpen } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { usdFromCredits } from "@/lib/models";
import { getI18n } from "@/lib/i18n/server";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE, type Endpoint } from "@/lib/types";
import { Button, Card, CardHeader, Empty, Stat } from "@/components/ui";
import { UsageTable, type UsageRow } from "./usage-table";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.usage"), description: t("usage.log.hint") };
}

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

  const { t, locale } = await getI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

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
          {t("usage.loadError")} {queryError.message}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={t("usage.stat.requests")}
          value={total.toLocaleString(numLocale)}
          hint={t("usage.stat.requestsHint")}
        />
        <Stat
          label={t("usage.stat.tokens")}
          value={totalTokens.toLocaleString(numLocale)}
          hint={t("usage.stat.tokensHint", {
            prompt: promptTokens.toLocaleString(numLocale),
            completion: completionTokens.toLocaleString(numLocale),
          })}
        />
        <Stat
          label={t("usage.stat.credits")}
          value={usdFromCredits(creditsSpent)}
          hint={t("usage.stat.creditsHint", {
            credits: creditsSpent.toLocaleString(numLocale),
          })}
        />
        <Stat
          label={t("usage.stat.errorRate")}
          value={`${errorRate.toFixed(1)}%`}
          hint={t("usage.stat.errorRateHint", {
            errors: errors.toLocaleString(numLocale),
          })}
          tone={errorRate >= 25 ? "bad" : errorRate >= 5 ? "warn" : "ok"}
        />
      </div>

      <Card>
        <CardHeader
          title={t("usage.log.title")}
          hint={t("usage.log.hint")}
          action={
            <Link
              href="/dashboard/quickstart"
              className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
            >
              <BookOpen size={13} />
              {t("usage.log.quickstart")}
            </Link>
          }
        />
        {total === 0 ? (
          <Empty
            title={t("usage.empty.title")}
            hint={t("usage.empty.hint")}
            action={
              <Link href="/dashboard/quickstart" className="inline-flex">
                <Button variant="primary" size="sm">
                  {t("usage.empty.action")}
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
        {t("usage.note")}
      </div>
    </div>
  );
}
