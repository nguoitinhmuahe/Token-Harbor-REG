import type { Metadata } from "next";
import {
  Activity,
  CircleCheck,
  CircleAlert,
  Clock3,
  Layers,
  Timer,
} from "lucide-react";
import { publicModels, type PublicModel } from "@/lib/models";
import { createServiceClient } from "@/lib/supabase/server";
import { SiteNav } from "@/components/site-nav";
import { Badge, Card, Empty, Stat } from "@/components/ui";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "Status",
  description:
    "Live gateway health: 24-hour success rate, average latency and the models currently served.",
  other: { refresh: "60" },
};

const WINDOW_MS = 24 * 60 * 60 * 1000;
const SUCCESS_TARGET = 0.95;
const REFRESH_SECONDS = 60;

interface UsageStats {
  requests: number | string | null;
  errors: number | string | null;
  avg_latency: number | string | null;
}

function toNumber(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function formatPrice(creditsPerMtok: number): string {
  const usd = creditsPerMtok / 1_000_000;
  return usd >= 0.01 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function formatGeneratedAt(date: Date): string {
  return date.toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export default async function StatusPage() {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const generatedAt = new Date();
  const db = createServiceClient();

  const [statsResult, models] = await Promise.all([
      db.rpc("usage_stats", { p_user: null, p_since: since }),
      publicModels(),
    ]);

  const stats = ((statsResult.data ?? []) as unknown as UsageStats[])[0];
  const total = toNumber(stats?.requests);
  const errors = Math.min(toNumber(stats?.errors), total);
  const successRate = total > 0 ? (total - errors) / total : 1;
  const successPct = Math.round(successRate * 1000) / 10;
  const avgLatency = Math.round(toNumber(stats?.avg_latency));
  const queriesHealthy = statsResult.error === null;
  const operational = queriesHealthy && successRate >= SUCCESS_TARGET;

  return (
    <div className="min-h-dvh bg-ink">
      <SiteNav />

      <main className="mx-auto max-w-4xl px-4 py-10 md:py-14">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
              Platform status
            </h1>
            <p className="mt-1 text-[13px] text-muted">
              Gateway health for the trailing 24 hours. Refreshes automatically
              every {REFRESH_SECONDS} seconds.
            </p>
          </div>
          <Badge tone="neutral" className="gap-1.5 px-2.5 py-1">
            <Clock3 size={12} />
            updated {formatGeneratedAt(generatedAt)} UTC
          </Badge>
        </div>

        <Card
          className={
            operational
              ? "mt-6 border-ok/30 bg-ok/[0.06] p-6 md:p-8"
              : "mt-6 border-warn/30 bg-warn/[0.06] p-6 md:p-8"
          }
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-4">
              <span
                className={
                  operational
                    ? "grid size-14 shrink-0 place-items-center rounded-full bg-ok/15 text-ok"
                    : "grid size-14 shrink-0 place-items-center rounded-full bg-warn/15 text-warn"
                }
              >
                {operational ? (
                  <CircleCheck size={28} />
                ) : (
                  <CircleAlert size={28} />
                )}
              </span>
              <div>
                <div
                  className={
                    operational
                      ? "text-2xl font-semibold tracking-tight text-ok md:text-3xl"
                      : "text-2xl font-semibold tracking-tight text-warn md:text-3xl"
                  }
                >
                  {operational ? "Operational" : "Degraded"}
                </div>
                <p className="mt-1 text-[12.5px] text-muted">
                  {operational
                    ? "All gateway endpoints are answering within the success target."
                    : `Success rate is below the ${Math.round(
                        SUCCESS_TARGET * 100,
                      )}% target or telemetry is unavailable.`}
                </p>
              </div>
            </div>
            <Badge
              tone={operational ? "ok" : "warn"}
              className="w-fit px-3 py-1.5 text-[12px]"
            >
              <span
                className={
                  operational
                    ? "size-1.5 rounded-full bg-ok"
                    : "size-1.5 rounded-full bg-warn"
                }
              />
              {operational ? "no incident" : "investigating"}
            </Badge>
          </div>
        </Card>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="24h success rate"
            value={`${successPct.toFixed(1)}%`}
            hint={`target ≥ ${Math.round(SUCCESS_TARGET * 100)}%`}
            tone={successRate >= SUCCESS_TARGET ? "ok" : "warn"}
          />
          <Stat
            label="Avg latency"
            value={avgLatency > 0 ? `${formatCount(avgLatency)} ms` : "—"}
            hint="across all endpoints"
          />
          <Stat
            label="Requests · 24h"
            value={formatCount(total)}
            hint="all customers"
          />
          <Stat
            label="Active models"
            value={formatCount(models.length)}
            hint="routable right now"
            tone={models.length > 0 ? "default" : "warn"}
          />
        </div>

        <Card className="mt-4">
          <div className="mb-4 flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-md bg-mint/10 text-mint">
              <Layers size={14} />
            </span>
            <div>
              <h2 className="text-[13px] font-semibold tracking-tight">
                Active model catalog
              </h2>
              <p className="text-[12px] text-muted">
                Models the gateway will route requests to.
              </p>
            </div>
          </div>

          {models.length === 0 ? (
            <Empty
              title="No models are active"
              hint="The operator has not published any models. Requests will fail until one is enabled."
            />
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
              {models.map((model: PublicModel) => (
                <li
                  key={model.id}
                  className="flex flex-wrap items-center justify-between gap-3 bg-panel-2/40 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-fg">
                        {model.name}
                      </span>
                      <code className="font-mono text-[11.5px] text-dim">
                        {model.id}
                      </code>
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted">
                      <Activity size={12} className="text-dim" />
                      {formatContext(model.context_window)} context
                    </p>
                  </div>
                  <div className="flex items-center gap-4 text-[12px]">
                    <span className="num text-mint">
                      {formatPrice(model.price_in_per_mtok)} in
                    </span>
                    <span className="num text-violet">
                      {formatPrice(model.price_out_per_mtok)} out
                    </span>
                    <Badge tone="ok">live</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11.5px] text-dim">
          <span className="flex items-center gap-1.5">
            <Timer size={12} />
            window: trailing 24 hours
          </span>
          <span>{`prices are USD per 1M tokens; 1,000,000 credits = $1`}</span>
          <span className="flex items-center gap-1.5">
            <Clock3 size={12} />
            auto-refresh: {REFRESH_SECONDS}s
          </span>
        </div>
      </main>
    </div>
  );
}
