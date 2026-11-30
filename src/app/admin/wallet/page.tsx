import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Search, Wallet } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { usdFromCredits } from "@/lib/models";
import { formatVnd } from "@/lib/vnd";
import type { OrderStatus } from "@/lib/types";
import {
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Stat,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";
import { WalletForm } from "./wallet-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Wallets",
  description:
    "Search accounts, top up the VND wallet and review wallet purchases.",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_LIMIT = 20;
const ORDER_LIMIT = 20;

const ORDER_COLUMNS =
  "id, package_name, amount_display, credits, payment_method, status, created_at";

const STATUS_TONE: Record<OrderStatus, "warn" | "ok" | "bad"> = {
  pending: "warn",
  approved: "ok",
  rejected: "bad",
};

interface UserOption {
  id: string;
  email: string;
}

interface WalletProfile {
  id: string;
  email: string;
  wallet_vnd: number;
  balance_credits: number;
}

interface OrderRow {
  id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  payment_method: string;
  status: OrderStatus;
  created_at: string;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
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

export default async function AdminWalletPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; user?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const userId = (params.user ?? "").trim();

  const db = createServiceClient();

  const searchResult = q
    ? await db
        .from("profiles")
        .select("id, email")
        .ilike("email", `%${escapeLike(q)}%`)
        .order("created_at", { ascending: false })
        .limit(SEARCH_LIMIT)
        .returns<UserOption[]>()
    : null;

  let profile: WalletProfile | null = null;
  let orders: OrderRow[] = [];
  let userError: string | null = null;

  if (userId && !UUID_RE.test(userId)) userError = "Invalid user ID.";

  if (UUID_RE.test(userId)) {
    const [profileRes, walletRes, otherRes] = await Promise.all([
      db
        .from("profiles")
        .select("id, email, wallet_vnd, balance_credits")
        .eq("id", userId)
        .maybeSingle<WalletProfile>(),
      db
        .from("orders")
        .select(ORDER_COLUMNS)
        .eq("user_id", userId)
        .eq("payment_method", "wallet")
        .order("created_at", { ascending: false })
        .limit(ORDER_LIMIT)
        .returns<OrderRow[]>(),
      db
        .from("orders")
        .select(ORDER_COLUMNS)
        .eq("user_id", userId)
        .neq("payment_method", "wallet")
        .order("created_at", { ascending: false })
        .limit(ORDER_LIMIT)
        .returns<OrderRow[]>(),
    ]);

    userError = profileRes.error?.message ?? walletRes.error?.message ?? otherRes.error?.message ?? (!profileRes.data ? "User not found." : null);
    profile = profileRes.data ?? null;
    orders = [...(walletRes.data ?? []), ...(otherRes.data ?? [])].slice(
      0,
      ORDER_LIMIT,
    );
  }

  const matches = searchResult?.data ?? [];
  const searchError = searchResult?.error?.message ?? null;

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Find an account by email, then top up its VND{" "}
        <span className="text-mint">wallet</span>. Wallet balance buys shop packs;
        credits are spent on gateway calls.
      </p>

      <form action="/admin/wallet" method="get" className="flex gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim"
          />
          <Input
            name="q"
            defaultValue={q}
            placeholder="Search by email"
            className="pl-8"
            aria-label="Search users by email"
          />
        </div>
        <Button type="submit" size="md" variant="secondary">
          Search
        </Button>
        {(q || userId) && (
          <Link
            href="/admin/wallet"
            className="inline-flex h-10 items-center rounded-lg px-3 text-[12px] text-muted hover:text-fg"
          >
            Clear
          </Link>
        )}
      </form>

      {searchError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not search users: {searchError}
        </Card>
      )}

      {q && !searchError && (
        <Card>
          <h2 className="mb-3 text-[13px] font-semibold tracking-tight">
            Accounts matching &ldquo;{q}&rdquo;
          </h2>
          {matches.length === 0 ? (
            <Empty
              title={`No users match "${q}"`}
              hint="Try a shorter fragment of the email address."
            />
          ) : (
            <ul className="divide-y divide-line/60">
              {matches.map((user) => (
                <li
                  key={user.id}
                  className="flex items-center justify-between gap-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">
                    {user.email}
                  </span>
                  <Link
                    href={`/admin/wallet?user=${user.id}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
                    className="inline-flex items-center gap-1 rounded-md border border-line px-2.5 py-1 text-[12px] text-muted hover:border-line-2 hover:text-fg"
                  >
                    Open
                    <ArrowRight size={13} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {userError && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load the wallet: {userError}
        </Card>
      )}

      {!userError && profile && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Stat
              label="Wallet balance"
              value={formatVnd(profile.wallet_vnd)}
              hint="Buys shop packs"
            />
            <Stat
              label="Credits"
              value={usdFromCredits(profile.balance_credits)}
              hint={`${profile.balance_credits.toLocaleString("en-US")} credits spent on calls`}
            />
          </div>

          <Card>
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[13px] font-semibold tracking-tight">
                  Adjust wallet
                </h2>
                <p className="mt-0.5 truncate text-[12px] text-muted">
                  {profile.email}
                </p>
              </div>
              <span className="mt-0.5 shrink-0 text-mint">
                <Wallet size={16} />
              </span>
            </div>
            <WalletForm
              key={profile.id}
              userId={profile.id}
              email={profile.email}
              walletVnd={profile.wallet_vnd}
            />
          </Card>

          <Card>
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[13px] font-semibold tracking-tight">
                  Recent orders
                </h2>
                <p className="mt-0.5 text-[12px] text-muted">
                  Wallet purchases first, then top-up orders.
                </p>
              </div>
              <Badge tone="neutral">{orders.length} shown</Badge>
            </div>

            {orders.length === 0 ? (
              <Empty
                title="No orders yet"
                hint="Wallet buys and top-up requests appear here."
              />
            ) : (
              <TableWrap>
                <thead>
                  <tr>
                    <Th>When</Th>
                    <Th>Pack</Th>
                    <Th>Method</Th>
                    <Th className="text-right">Credits</Th>
                    <Th className="text-right">Amount</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order.id} className="hover:bg-panel-2/40">
                      <Td className="whitespace-nowrap text-dim">
                        {formatWhen(order.created_at)}
                      </Td>
                      <Td className="max-w-56 truncate">
                        {order.package_name}
                      </Td>
                      <Td>
                        <Badge
                          tone={
                            order.payment_method === "wallet" ? "mint" : "neutral"
                          }
                        >
                          {order.payment_method}
                        </Badge>
                      </Td>
                      <Td className="num text-right text-[11.5px]">
                        {order.credits.toLocaleString("en-US")}
                      </Td>
                      <Td className="num whitespace-nowrap text-right text-[11.5px] text-muted">
                        {order.amount_display}
                      </Td>
                      <Td>
                        <Badge tone={STATUS_TONE[order.status]}>
                          {order.status}
                        </Badge>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </Card>
        </>
      )}

      {!q && !userId && (
        <Card>
          <Empty
            title="Search for an account"
            hint="Enter an email above, open the account, then adjust its wallet."
          />
        </Card>
      )}

      {q && !userId && !searchError && matches.length === 0 && (
        <p className="text-[12px] text-dim">
          No account selected. Pick one above to adjust its wallet.
        </p>
      )}
    </div>
  );
}
