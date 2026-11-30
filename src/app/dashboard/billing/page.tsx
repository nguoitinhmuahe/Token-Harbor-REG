"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Gift, ReceiptText, ShoppingBag } from "lucide-react";
import type { Order, OrderStatus } from "@/lib/types";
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

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function formatCredits(value: number): string {
  return value.toLocaleString("en-US");
}

function formatUsd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(2)}`;
}

function BillingContent() {
  const router = useRouter();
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
            payload?.error ?? `Could not load orders (${response.status}).`,
          );
          setOrders([]);
          return;
        }

        setOrders(payload.orders ?? []);
        setPages(Math.max(1, payload.pages ?? 1));
        setTotal(payload.total ?? 0);
      } catch {
        if (!cancelled) {
          setListError("Network error — check your connection and retry.");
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
  }, [page]);

  const redeem = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (redeeming) return;

      const trimmed = code.trim();
      if (!trimmed) {
        setRedeemError("Enter a gift code.");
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
            payload?.error ?? `Could not redeem the code (${response.status}).`,
          );
          return;
        }

        setNewBalance(typeof payload.balance === "number" ? payload.balance : null);
        setCode("");
        router.refresh();
      } catch {
        setRedeemError("Network error — check your connection and retry.");
      } finally {
        setRedeeming(false);
      }
    },
    [code, redeeming, router],
  );

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 border-mint/20 bg-mint/[0.04] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <ShoppingBag size={16} className="mt-0.5 shrink-0 text-mint" />
          <div>
            <p className="text-[13px] font-medium">Need more credits?</p>
            <p className="mt-0.5 text-[12px] text-muted">
              Packages are paid by transfer and credited once the operator
              approves the order.
            </p>
          </div>
        </div>
        <Link href="/shop" className="inline-flex shrink-0">
          <Button variant="primary" size="sm">
            Buy credits
            <ArrowRight size={13} />
          </Button>
        </Link>
      </Card>

      <Card>
        <CardHeader
          title="Redeem a code"
          hint="Gift codes add credits immediately — no approval step."
        />
        {newBalance !== null ? (
          <div className="rounded-lg border border-ok/30 bg-ok/[0.06] px-4 py-4 text-center">
            <Gift size={24} className="mx-auto text-ok" />
            <p className="mt-2 text-[13px] font-medium">Code redeemed</p>
            <p className="num mt-1 text-[12px] text-muted">
              New balance: {formatCredits(newBalance)} credits (
              {formatUsd(newBalance)})
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={() => setNewBalance(null)}
            >
              Redeem another
            </Button>
          </div>
        ) : (
          <form onSubmit={(event) => void redeem(event)} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Label htmlFor="redeem-code">Gift code</Label>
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
              Redeem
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
          title="Your orders"
          hint={
            total > 0
              ? `${total.toLocaleString("en-US")} order${total === 1 ? "" : "s"} total`
              : "Top-ups you have submitted."
          }
          action={
            <Link
              href="/shop"
              className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
            >
              <ShoppingBag size={13} />
              Shop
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
            Loading orders…
          </div>
        ) : orders.length === 0 ? (
          <Empty
            title="No orders yet"
            hint="Buy a credit package or redeem a gift code to see it here."
            action={
              <Link href="/shop" className="inline-flex">
                <Button variant="primary" size="sm">
                  <ReceiptText size={13} />
                  Browse packages
                </Button>
              </Link>
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Placed</Th>
                <Th>Package</Th>
                <Th className="text-right">Amount</Th>
                <Th className="text-right">Credits</Th>
                <Th>Method</Th>
                <Th>Reference</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-panel-2/50">
                  <Td className="whitespace-nowrap text-[11.5px] text-muted">
                    {formatWhen(order.created_at)}
                  </Td>
                  <Td className="font-medium">{order.package_name}</Td>
                  <Td className="num text-right">{order.amount_display}</Td>
                  <Td className="num text-right text-muted">
                    {formatCredits(order.credits)}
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
  return (
    <Suspense
      fallback={
        <div className="flex items-center gap-2 py-10 text-[12px] text-muted">
          <Spinner />
          Loading billing…
        </div>
      }
    >
      <BillingContent />
    </Suspense>
  );
}
