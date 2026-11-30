import type { Metadata } from "next";
import Link from "next/link";
import { Receipt } from "lucide-react";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import type { OrderStatus } from "@/lib/types";
import {
  Badge,
  Card,
  Empty,
  Pager,
  TableWrap,
  Td,
  Th,
  cn,
} from "@/components/ui";
import { OrderActions } from "./order-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Orders",
  description: "Review pending top-up orders and approve or reject them.",
};

const FILTERS: Array<{ value: OrderStatus | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

const STATUS_TONE: Record<OrderStatus, "warn" | "ok" | "bad"> = {
  pending: "warn",
  approved: "ok",
  rejected: "bad",
};

interface OrderRow {
  id: string;
  user_id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  payment_method: string;
  transaction_ref: string | null;
  status: OrderStatus;
  created_at: string;
  updated_at: string;
  profiles: { email: string } | { email: string }[] | null;
}

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function isStatus(value: string | undefined): value is OrderStatus {
  return value === "pending" || value === "approved" || value === "rejected";
}

function emailOf(row: OrderRow): string {
  const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
  return profile?.email ?? row.user_id;
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
}

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = isStatus(params.status) ? params.status : null;
  const page = parsePage(params.page);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();

  const countQueries = await Promise.all(
    (["pending", "approved", "rejected"] as const).map((value) =>
      db
        .from("orders")
        .select("id", { head: true, count: "exact" })
        .eq("status", value),
    ),
  );

  const counts: Record<OrderStatus | "all", number> = {
    pending: countQueries[0]?.count ?? 0,
    approved: countQueries[1]?.count ?? 0,
    rejected: countQueries[2]?.count ?? 0,
    all:
      (countQueries[0]?.count ?? 0) +
      (countQueries[1]?.count ?? 0) +
      (countQueries[2]?.count ?? 0),
  };

  let query = db
    .from("orders")
    .select("*, profiles(email)", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, to);

  if (status) query = query.eq("status", status);

  const { data, error, count } = await query;
  const orders = (data ?? []) as unknown as OrderRow[];
  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Approving an order credits the buyer immediately through the atomic
        ledger entry. Rejection leaves the balance untouched.
      </p>

      <div className="flex gap-1 overflow-x-auto">
        {FILTERS.map((filter) => {
          const active = (status ?? "all") === filter.value;
          const href = filter.value === "all" ? "/admin/orders" : `/admin/orders?status=${filter.value}`;
          return (
            <Link
              key={filter.value}
              href={href}
              className={cn(
                "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-[12px]",
                active
                  ? "border-line-2 bg-panel-2 text-fg"
                  : "border-line text-muted hover:text-fg",
              )}
            >
              {filter.label}
              <span className="num text-[11px] text-dim">{counts[filter.value]}</span>
            </Link>
          );
        })}
      </div>

      <Card>
        {error ? (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2.5 text-[12.5px] text-bad">
            Could not load orders: {error.message}
          </div>
        ) : orders.length === 0 ? (
          <Empty
            title={status ? `No ${status} orders` : "No orders yet"}
            hint={
              status === "pending"
                ? "New purchases will appear here for review."
                : "Orders show up as soon as buyers submit a transaction."
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Buyer</Th>
                <Th>Package</Th>
                <Th className="text-right">Amount</Th>
                <Th className="text-right">Credits</Th>
                <Th>Method</Th>
                <Th>Ref</Th>
                <Th>Status</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-panel-2/40">
                  <Td className="whitespace-nowrap text-muted">
                    {formatWhen(order.created_at)}
                  </Td>
                  <Td>
                    <span
                      className="block max-w-48 truncate"
                      title={emailOf(order)}
                    >
                      {emailOf(order)}
                    </span>
                  </Td>
                  <Td className="whitespace-nowrap">{order.package_name}</Td>
                  <Td className="num whitespace-nowrap text-right font-medium">
                    {order.amount_display}
                  </Td>
                  <Td className="num whitespace-nowrap text-right text-muted">
                    {order.credits.toLocaleString("en-US")}
                  </Td>
                  <Td className="whitespace-nowrap text-muted">
                    {order.payment_method}
                  </Td>
                  <Td className="max-w-36 truncate font-mono text-[11px] text-dim">
                    {order.transaction_ref ?? "—"}
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONE[order.status]}>{order.status}</Badge>
                  </Td>
                  <Td className="text-right">
                    {order.status === "pending" ? (
                      <OrderActions
                        orderId={order.id}
                        packageName={order.package_name}
                        email={emailOf(order)}
                      />
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-dim">
                        <Receipt size={12} />
                        {formatWhen(order.updated_at)}
                      </span>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <div className="flex items-center justify-between">
        <span className="num text-[12px] text-dim">
          {total.toLocaleString("en-US")} order{total === 1 ? "" : "s"}
        </span>
        <Pager
          page={page}
          pages={pages}
          base="/admin/orders"
          query={{ status: status ?? undefined }}
        />
      </div>
    </div>
  );
}
