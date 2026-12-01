"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Gift, ReceiptText, ShoppingBag } from "lucide-react";
import type { Order, OrderStatus } from "@/lib/types";
import { useI18n } from "@/components/i18n-provider";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Input,
  Label,
  Pager,
  Spinner,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";

interface OrdersResponse {
  ok?: boolean;
  error?: string;
  orders?: Order[];
  page?: number;
  pages?: number;
  total?: number;
}

interface RedeemResponse {
  ok?: boolean;
  error?: string;
  balance?: number;
}

const STATUS_TONES: Record<OrderStatus, "warn" | "ok" | "bad"> = {
  pending: "warn",
  approved: "ok",
  rejected: "bad",
};

function parsePage(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function formatWhen(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function formatCredits(value: number, locale: string): string {
  return value.toLocaleString(locale);
}

function formatUsd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(2)}`;
}

function BillingContent() {
  const router = useRouter();
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;
  const searchParams = useSearchParams();
  const page = parsePage(searchParams.get("page"));

  const [orders, setOrders] = useState<Order[]>([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");

  const [code, setCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState("");
  const [newBalance, setNewBalance] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setListError("");

    const load = async () => {
      try {
        const response = await fetch(`/api/user/orders?page=${page}`, {
          cache: "no-store",
        });
        const payload = (await response
          .json()
          .catch(() => null)) as OrdersResponse | null;

        if (cancelled) return;
        if (!response.ok || payload?.ok !== true) {
          setListError(
            payload?.error ?? t("billing.loadError", { status: response.status }),
          );
          setOrders([]);
          return;
        }

        setOrders(payload.orders ?? []);
        setPages(Math.max(1, payload.pages ?? 1));
        setTotal(payload.total ?? 0);
      } catch {
        if (!cancelled) {
          setListError(t("billing.network"));
          setOrders([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [page, t]);

  const redeem = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (redeeming) return;

      const trimmed = code.trim();
      if (!trimmed) {
        setRedeemError(t("billing.codeRequired"));
        return;
      }

      setRedeeming(true);
      setRedeemError("");

      try {
        const response = await fetch("/api/user/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: trimmed }),
        });
        const payload = (await response
          .json()
          .catch(() => null)) as RedeemResponse | null;

        if (!response.ok || payload?.ok !== true) {
          setRedeemError(
            payload?.error ?? t("billing.redeem.err", { status: response.status }),
          );
          return;
        }

        setNewBalance(typeof payload.balance === "number" ? payload.balance : null);
        setCode("");
        router.refresh();
      } catch {
        setRedeemError(t("billing.network"));
      } finally {
        setRedeeming(false);
      }
    },
    [code, redeeming, router, t],
  );

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 border-mint/20 bg-mint/[0.04] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <ShoppingBag size={16} className="mt-0.5 shrink-0 text-mint" />
          <div>
            <p className="text-[13px] font-medium">{t("billing.more.title")}</p>
            <p className="mt-0.5 text-[12px] text-muted">
              {t("billing.more.body")}
            </p>
          </div>
        </div>
        <Link href="/shop" className="inline-flex shrink-0">
          <Button variant="primary" size="sm">
            {t("billing.more.cta")}
            <ArrowRight size={13} />
          </Button>
        </Link>
      </Card>

      <Card>
        <CardHeader
          title={t("billing.redeem.title")}
          hint={t("billing.redeem.hint")}
        />
        {newBalance !== null ? (
          <div className="rounded-lg border border-ok/30 bg-ok/[0.06] px-4 py-4 text-center">
            <Gift size={24} className="mx-auto text-ok" />
            <p className="mt-2 text-[13px] font-medium">{t("billing.redeemed")}</p>
            <p className="num mt-1 text-[12px] text-muted">
              {t("billing.newBalance", {
                credits: formatCredits(newBalance, numLocale),
                usd: formatUsd(newBalance),
              })}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={() => setNewBalance(null)}
            >
              {t("billing.redeemAnother")}
            </Button>
          </div>
        ) : (
          <form onSubmit={(event) => void redeem(event)} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Label htmlFor="redeem-code">{t("billing.redeem.label")}</Label>
              <Input
                id="redeem-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="TOPUP-XXXX-XXXX"
                className="font-mono uppercase"
                maxLength={64}
                autoComplete="off"
                autoCapitalize="characters"
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              loading={redeeming}
              className="sm:w-auto"
            >
              {t("billing.redeem.cta")}
            </Button>
          </form>
        )}
        {redeemError && (
          <p
            role="alert"
            className="mt-2 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad"
          >
            {redeemError}
          </p>
        )}
      </Card>

      <Card>
        <CardHeader
          title={t("billing.orders.title")}
          hint={
            total > 0
              ? total === 1
                ? t("billing.orders.countOne")
                : t("billing.orders.count", {
                    total: total.toLocaleString(numLocale),
                  })
              : t("billing.orders.hint")
          }
          action={
            <Link
              href="/shop"
              className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
            >
              <ShoppingBag size={13} />
              {t("billing.shop")}
            </Link>
          }
        />

        {listError && (
          <div className="mb-3 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
            {listError}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-muted">
            <Spinner />
            {t("billing.loading")}
          </div>
        ) : orders.length === 0 ? (
          <Empty
            title={t("billing.orders.empty.title")}
            hint={t("billing.orders.empty.hint")}
            action={
              <Link href="/shop" className="inline-flex">
                <Button variant="primary" size="sm">
                  <ReceiptText size={13} />
                  {t("billing.browse")}
                </Button>
              </Link>
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>{t("billing.table.placed")}</Th>
                <Th>{t("billing.table.package")}</Th>
                <Th className="text-right">{t("billing.table.amount")}</Th>
                <Th className="text-right">{t("billing.table.credits")}</Th>
                <Th>{t("billing.table.method")}</Th>
                <Th>{t("billing.table.reference")}</Th>
                <Th>{t("billing.table.status")}</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-panel-2/50">
                  <Td className="whitespace-nowrap text-[11.5px] text-muted">
                    {formatWhen(order.created_at, numLocale)}
                  </Td>
                  <Td className="font-medium">{order.package_name}</Td>
                  <Td className="num text-right">{order.amount_display}</Td>
                  <Td className="num text-right text-muted">
                    {formatCredits(order.credits, numLocale)}
                  </Td>
                  <Td className="capitalize text-muted">
                    {order.payment_method}
                  </Td>
                  <Td className="max-w-44 truncate font-mono text-[11px] text-dim">
                    {order.transaction_ref ?? "—"}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONES[order.status]}>
                      {order.status}
                    </Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}

        <Pager page={page} pages={pages} base="/dashboard/billing" />
      </Card>
    </div>
  );
}

export default function BillingPage() {
  const { t } = useI18n();
  return (
    <Suspense
      fallback={
        <div className="flex items-center gap-2 py-10 text-[12px] text-muted">
          <Spinner />
          {t("billing.spinner")}
        </div>
      }
    >
      <BillingContent />
    </Suspense>
  );
}
