import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CreditCard,
  FlaskConical,
  KeyRound,
  ShieldCheck,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import { requireUser } from "@/lib/auth";
import { usdFromCredits } from "@/lib/models";
import { getI18n } from "@/lib/i18n/server";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Stat,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.overview"), description: t("dash.meterNote") };
}

interface UsageAggregate {
  requests: number | string | null;
  total_tokens: number | string | null;
}

interface RecentRequest {
  id: number;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  credits_charged: number;
  status_code: number;
  created_at: string;
}

function toNumber(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatWhen(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const stamp = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
  return `${stamp} UTC`;
}

function statusTone(code: number): "ok" | "warn" | "bad" {
  if (code >= 200 && code < 300) return "ok";
  if (code === 429) return "warn";
  return "bad";
}

export default async function DashboardOverviewPage() {
  const { userId, profile } = await requireUser();
  const supabase = await createSupabaseServer();
  const { t, locale } = await getI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

  const quickLinks = [
    {
      href: "/dashboard/quickstart",
      label: t("dash.quick.connect.label"),
      hint: t("dash.quick.connect.hint"),
      icon: BookOpen,
    },
    {
      href: "/dashboard/keys",
      label: t("dash.quick.createKey.label"),
      hint: t("dash.quick.createKey.hint"),
      icon: KeyRound,
    },
    {
      href: "/dashboard/playground",
      label: t("dash.quick.playground.label"),
      hint: t("dash.quick.playground.hint"),
      icon: FlaskConical,
    },
    {
      href: "/dashboard/billing",
      label: t("dash.quick.billing.label"),
      hint: t("dash.quick.billing.hint"),
      icon: CreditCard,
    },
    {
      href: "/dashboard/wallet",
      label: t("dash.quick.wallet.label"),
      hint: t("dash.quick.wallet.hint"),
      icon: Wallet,
    },
  ];

  const [aggregateResult, recentResult] = await Promise.all([
    supabase.rpc("usage_stats", { p_user: userId, p_since: null }),
    supabase
      .from("usage_logs")
      .select(
        "id, model, prompt_tokens, completion_tokens, total_tokens, credits_charged, status_code, created_at",
      )
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(5),
  ]);

  const aggregate = (
    (aggregateResult.data ?? []) as unknown as UsageAggregate[]
  )[0];
  const totalRequests = toNumber(aggregate?.requests);
  const totalTokens = toNumber(aggregate?.total_tokens);
  const recent = (recentResult.data ?? []) as unknown as RecentRequest[];
  const balance = profile.balance_credits;
  const empty = balance === 0;
  const queryError = aggregateResult.error ?? recentResult.error;

  return (
    <div className="space-y-5">
      {empty && (
        <Card className="flex flex-col gap-3 border-warn/30 bg-warn/10 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-[13px] font-medium text-warn">
                {t("dash.emptyBalance.title")}
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                {t("dash.emptyBalance.body")}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link href="/dashboard/wallet" className="inline-flex">
              <Button variant="secondary" size="sm">
                <Wallet size={14} />
                {t("dash.emptyBalance.topup")}
              </Button>
            </Link>
            <Link href="/shop" className="inline-flex">
              <Button variant="primary" size="sm">
                {t("dash.emptyBalance.buy")}
                <ArrowRight size={14} />
              </Button>
            </Link>
          </div>
        </Card>
      )}

      {queryError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          {t("dash.loadError")} {queryError.message}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          label={t("dash.stat.balance")}
          value={usdFromCredits(balance)}
          hint={t("dash.stat.balanceHint", { credits: balance.toLocaleString(numLocale) })}
          tone={balance === 0 ? "bad" : "ok"}
        />
        <Stat
          label={t("dash.stat.requests")}
          value={totalRequests.toLocaleString(numLocale)}
          hint={t("dash.stat.requestsHint")}
        />
        <Stat
          label={t("dash.stat.tokens")}
          value={totalTokens.toLocaleString(numLocale)}
          hint={t("dash.stat.tokensHint")}
        />
      </div>

      <Card>
        <CardHeader
          title={t("dash.recent.title")}
          hint={t("dash.recent.hint")}
          action={
            <Link
              href="/dashboard/usage"
              className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
            >
              {t("dash.recent.viewAll")}
              <ArrowUpRight size={13} />
            </Link>
          }
        />
        {recent.length === 0 ? (
          <Empty
            title={t("dash.recent.empty.title")}
            hint={t("dash.recent.empty.hint")}
            action={
              <Link href="/dashboard/quickstart" className="inline-flex">
                <Button variant="primary" size="sm">
                  {t("dash.recent.empty.action")}
                </Button>
              </Link>
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>{t("dash.table.when")}</Th>
                <Th>{t("dash.table.model")}</Th>
                <Th className="text-right">{t("dash.table.tokens")}</Th>
                <Th className="text-right">{t("dash.table.credits")}</Th>
                <Th>{t("dash.table.status")}</Th>
              </tr>
            </thead>
            <tbody>
              {recent.map((row) => (
                <tr key={row.id} className="hover:bg-panel-2/60">
                  <Td className="whitespace-nowrap text-muted">
                    {formatWhen(row.created_at, numLocale)}
                  </Td>
                  <Td className="font-mono text-[12px]">{row.model}</Td>
                  <Td className="num text-right">
                    {row.total_tokens.toLocaleString(numLocale)}
                  </Td>
                  <Td className="num text-right text-muted">
                    {row.credits_charged.toLocaleString(numLocale)}
                  </Td>
                  <Td>
                    <Badge tone={statusTone(row.status_code)}>
                      {row.status_code}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Card>
        <CardHeader
          title={t("dash.quick.title")}
          hint={t("dash.quick.hint")}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          {quickLinks.map((link) => {
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                className="group flex items-start gap-2.5 rounded-lg border border-line bg-panel-2/40 p-3 hover:border-line-2 hover:bg-panel-2"
              >
                <span className="mt-0.5 text-dim group-hover:text-mint">
                  <Icon size={16} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[12.5px] font-medium">
                    {link.label}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] text-muted">
                    {link.hint}
                  </span>
                </span>
              </Link>
            );
          })}
        </div>
      </Card>

      {profile.role === "admin" && (
        <Card className="flex flex-col gap-3 border-violet/25 bg-violet/10 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <ShieldCheck size={16} className="mt-0.5 shrink-0 text-violet" />
            <div>
              <p className="text-[13px] font-medium text-violet">
                {t("dash.admin.title")}
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                {t("dash.admin.body")}
              </p>
            </div>
          </div>
          <Link href="/admin" className="inline-flex shrink-0">
            <Button variant="secondary" size="sm">
              {t("dash.admin.open")}
              <ArrowRight size={14} />
            </Button>
          </Link>
        </Card>
      )}

      <div className="flex items-center gap-2 text-[11.5px] text-dim">
        <BarChart3 size={13} />
        {t("dash.meterNote")}
      </div>
    </div>
  );
}
