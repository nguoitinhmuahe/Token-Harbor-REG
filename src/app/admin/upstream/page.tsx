import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { PAGE_SIZE } from "@/lib/types";
import type { UpstreamStatus } from "@/lib/types";
import { Card, Pager } from "@/components/ui";
import { PoolManager, type PoolKey } from "./pool-manager";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Upstream pool",
  description:
    "Import upstream API keys, run fleet health checks and control routing availability.",
};

const COLUMNS =
  "id, label, base_url, api_key, quota_check_url, is_active, status, req_used, error_count, cooldown_until, last_checked_at, last_used_at, created_at";

interface RawKey {
  id: string;
  label: string;
  base_url: string;
  api_key: string;
  quota_check_url: string | null;
  is_active: boolean;
  status: UpstreamStatus;
  req_used: number;
  error_count: number;
  cooldown_until: string | null;
  last_checked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function toPoolKey(row: RawKey): PoolKey {
  return {
    id: row.id,
    label: row.label,
    base_url: row.base_url,
    quota_check_url: row.quota_check_url,
    tail: row.api_key.slice(-8),
    is_active: row.is_active,
    status: row.status,
    req_used: row.req_used,
    error_count: row.error_count,
    cooldown_until: row.cooldown_until,
    last_checked_at: row.last_checked_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

export default async function AdminUpstreamPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const page = parsePage(params.page);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const supabase = await createSupabaseServer();
  const { data, error, count } = await supabase
    .from("upstream_keys")
    .select(COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to);

  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const keys = ((data ?? []) as unknown as RawKey[]).map(toPoolKey);

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Upstream keys are selected round-robin by least recent use. Checks mark a
        key <span className="text-warn">cooldown</span>,{" "}
        <span className="text-violet">exhausted</span> or{" "}
        <span className="text-bad">invalid</span>; only{" "}
        <span className="text-ok">healthy</span>, active keys serve traffic.
      </p>

      {error ? (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load upstream keys: {error.message}
        </Card>
      ) : (
        <PoolManager keys={keys} />
      )}

      <Pager page={page} pages={pages} base="/admin/upstream" />
    </div>
  );
}
