import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  Server,
  Settings,
  ShoppingCart,
  Ticket,
  TriangleAlert,
  Users,
} from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { Card, CardHeader, Stat } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin overview",
  description: "Fleet health, pending orders and account totals at a glance.",
};

const QUICK_LINKS = [
  {
    href: "/admin/upstream",
    label: "Manage the upstream pool",
    hint: "Import keys, run health checks, toggle or remove servers.",
    icon: Server,
  },
  {
    href: "/admin/orders",
    label: "Review pending orders",
    hint: "Approve or reject submitted payment references.",
    icon: ShoppingCart,
  },
  {
    href: "/admin/codes",
    label: "Issue redemption codes",
    hint: "Generate top-up codes with usage caps and expiry.",
    icon: Ticket,
  },
  {
    href: "/admin/users",
    label: "Manage users",
    hint: "Adjust roles, balances and ban state.",
    icon: Users,
  },
  {
    href: "/admin/settings",
    label: "Site settings",
    hint: "Pricing, models, payment instructions and webhook.",
    icon: Settings,
  },
] as const;

function num(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString("en-US");
}

export default async function AdminOverviewPage() {
  await requireAdmin();
  const supabase = await createSupabaseServer();

  const [
    totalResult,
    healthyResult,
    cooldownResult,
    invalidResult,
    pendingResult,
    usersResult,
  ] = await Promise.all([
    supabase
      .from("upstream_keys")
      .select("*", { count: "exact", head: true }),
    supabase
      .from("upstream_keys")
      .select("*", { count: "exact", head: true })
      .eq("status", "healthy"),
    supabase
      .from("upstream_keys")
      .select("*", { count: "exact", head: true })
      .eq("status", "cooldown"),
    supabase
      .from("upstream_keys")
      .select("*", { count: "exact", head: true })
      .eq("status", "invalid"),
    supabase
      .from("orders")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase.from("profiles").select("*", { count: "exact", head: true }),
  ]);

  const total = totalResult.count ?? 0;
  const healthy = healthyResult.count ?? 0;
  const cooldown = cooldownResult.count ?? 0;
  const invalid = invalidResult.count ?? 0;
  const pending = pendingResult.count ?? 0;
  const users = usersResult.count ?? 0;

  const failure =
    totalResult.error ??
    healthyResult.error ??
    cooldownResult.error ??
    invalidResult.error ??
    pendingResult.error ??
    usersResult.error;

  const usable = total > 0 ? Math.round((healthy / total) * 100) : 0;

  return (
    <div className="space-y-5">
      {failure && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load fleet counters: {failure.message}
        </Card>
      )}

      {total > 0 && healthy === 0 && (
        <Card className="flex items-start gap-2.5 border-warn/30 bg-warn/10">
          <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
          <div>
            <p className="text-[13px] font-medium text-warn">
              No upstream key is healthy
            </p>
            <p className="mt-0.5 text-[12px] text-muted">
              Gateway calls will fall back to cooldown retries. Run a fleet test
              from the upstream page or import fresh keys.
            </p>
          </div>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          label="Upstream keys"
          value={num(total)}
          hint="every key in the pool"
        />
        <Stat
          label="Healthy"
          value={num(healthy)}
          hint={total > 0 ? `${usable}% of the pool` : "empty pool"}
          tone={healthy > 0 ? "ok" : "bad"}
        />
        <Stat
          label="Cooling down"
          value={num(cooldown)}
          hint="backed off after rate limits"
          tone={cooldown > 0 ? "warn" : "default"}
        />
        <Stat
          label="Invalid keys"
          value={num(invalid)}
          hint="rejected on auth"
          tone={invalid > 0 ? "bad" : "default"}
        />
        <Stat
          label="Pending orders"
          value={num(pending)}
          hint={pending > 0 ? "awaiting review" : "queue is clear"}
          tone={pending > 0 ? "warn" : "default"}
        />
        <Stat
          label="Users"
          value={num(users)}
          hint="registered accounts"
        />
      </div>

      <Card>
        <CardHeader
          title="Quick links"
          hint="Operator tasks, one click away."
        />
        <div className="grid gap-2 sm:grid-cols-2">
          {QUICK_LINKS.map((link) => {
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                className="group flex items-start gap-2.5 rounded-lg border border-line bg-panel-2/40 p-3 hover:border-line-2 hover:bg-panel-2"
              >
                <span className="mt-0.5 text-dim group-hover:text-violet">
                  <Icon size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium">
                    {link.label}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] text-muted">
                    {link.hint}
                  </span>
                </span>
                <ArrowRight
                  size={14}
                  className="mt-0.5 shrink-0 text-dim group-hover:text-fg"
                />
              </Link>
            );
          })}
        </div>
      </Card>

      <Card className="flex items-start gap-2.5 text-[12px] text-muted">
        <Server size={14} className="mt-0.5 shrink-0 text-dim" />
        <span>
          Fleet status is stored per key and refreshed by health checks on
          <Link
            href="/admin/upstream"
            className="ml-1 text-fg underline-offset-2 hover:underline"
          >
            the upstream page
          </Link>
          . Counters ignore disabled keys only in gateway routing, not here.
        </span>
      </Card>
    </div>
  );
}
