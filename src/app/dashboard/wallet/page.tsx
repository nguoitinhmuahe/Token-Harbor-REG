import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Bitcoin, ShoppingBag, Wallet } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { createServiceClient } from "@/lib/supabase/server";
import { formatVnd } from "@/lib/vnd";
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
import { RedeemForm } from "./redeem-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.wallet"), description: t("wallet.history.hint") };
}

const WALLET_MOVEMENTS = 20;

const STATUS_TONES: Record<string, "warn" | "ok" | "bad"> = {
  pending: "warn",
  approved: "ok",
  rejected: "bad",
};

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

function formatCredits(value: number, locale: string): string {
  return value.toLocaleString(locale);
}

export default async function WalletPage() {
  const { userId, profile } = await requireUser();
  const { t, locale } = await getI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

  const db = createServiceClient();
  const [profileResult, movementsResult] = await Promise.all([
    db
      .from("profiles")
      .select("wallet_vnd, balance_credits")
      .eq("id", userId)
      .maybeSingle<ProfileBalances>(),
    db
      .from("orders")
      .select(
        "id, package_name, amount_display, credits, payment_method, status, created_at",
      )
      .eq("user_id", userId)
      .eq("payment_method", "wallet")
      .order("created_at", { ascending: false })
      .limit(WALLET_MOVEMENTS)
      .returns<WalletOrder[]>(),
  ]);

  const wallet = profileResult.data?.wallet_vnd ?? 0;
  const credits = profileResult.data?.balance_credits ?? profile.balance_credits;
  const movements = movementsResult.data ?? [];
  const queryError = profileResult.error ?? movementsResult.error;

  return (
    <div className="space-y-5">
      <Card className="flex flex-col gap-3 border-mint/20 bg-mint/[0.04] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <ShoppingBag size={16} className="mt-0.5 shrink-0 text-mint" />
          <div>
            <p className="text-[13px] font-medium">{t("wallet.more.title")}</p>
            <p className="mt-0.5 text-[12px] text-muted">
              {t("wallet.more.body")}
            </p>
          </div>
        </div>
        <Link href="/shop" className="inline-flex shrink-0">
          <Button variant="primary" size="sm">
            {t("wallet.more.cta")}
            <ArrowRight size={13} />
          </Button>
        </Link>
      </Card>

      {queryError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          {t("wallet.loadError")} {queryError.message}
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Stat
          label={t("wallet.balance")}
          value={formatVnd(wallet)}
          hint={t("wallet.balanceHint")}
          tone={wallet === 0 ? "warn" : "ok"}
        />
        <Stat
          label={t("wallet.credit")}
          value={formatCredits(credits, numLocale)}
          hint={t("wallet.creditHint")}
          tone={credits === 0 ? "bad" : "ok"}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title={t("wallet.redeem.title")}
            hint={t("wallet.redeem.hint")}
          />
          <RedeemForm />
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title={t("wallet.btc.title")}
            hint={t("wallet.btc.hint")}
            action={<Badge tone="warn">{t("wallet.btc.soon")}</Badge>}
          />
          <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-line px-6 py-8 text-center">
            <span className="grid size-10 place-items-center rounded-lg bg-panel-2 text-dim">
              <Bitcoin size={18} />
            </span>
            <p className="mt-3 text-[12.5px] font-medium">
              {t("wallet.btc.soon")}
            </p>
            <p className="mt-1 max-w-xs text-[12px] text-muted">
              {t("wallet.btc.body")}
            </p>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title={t("wallet.history.title")}
          hint={t("wallet.history.hint")}
          action={
            <span className="inline-flex items-center gap-1 text-[12px] text-muted">
              <Wallet size={13} />
              {t("wallet.history.action")}
            </span>
          }
        />

        {movements.length === 0 ? (
          <Empty
            title={t("wallet.history.empty.title")}
            hint={t("wallet.history.empty.hint")}
            action={
              <Link href="/shop" className="inline-flex">
                <Button variant="primary" size="sm">
                  <ShoppingBag size={13} />
                  {t("wallet.more.cta")}
                </Button>
              </Link>
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>{t("wallet.table.when")}</Th>
                <Th>{t("wallet.table.package")}</Th>
                <Th className="text-right">{t("wallet.table.amount")}</Th>
                <Th className="text-right">{t("wallet.table.credits")}</Th>
                <Th>{t("wallet.table.status")}</Th>
              </tr>
            </thead>
            <tbody>
              {movements.map((row) => (
                <tr key={row.id} className="hover:bg-panel-2/50">
                  <Td className="whitespace-nowrap text-[11.5px] text-muted">
                    {formatWhen(row.created_at, numLocale)}
                  </Td>
                  <Td className="font-medium">{row.package_name}</Td>
                  <Td className="num text-right">{row.amount_display}</Td>
                  <Td className="num text-right text-muted">
                    {formatCredits(row.credits, numLocale)}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONES[row.status] ?? "neutral"}>
                      {row.status}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
