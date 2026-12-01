import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import type { AuthStyle, UpstreamStatus } from "@/lib/types";
import { Card, Pager } from "@/components/ui";
import { ProviderTable, type ProviderRow, type StatusCounts } from "./editor";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Providers",
  description:
    "Group upstream keys behind a provider: one base URL, auth style and key pool.",
};

const COLUMNS =
  "id, name, slug, base_url, auth_style, chat_path, notes, proxy_urls, is_active, created_at";

const STATUSES: readonly UpstreamStatus[] = [
  "healthy",
  "cooldown",
  "exhausted",
  "invalid",
];

interface RawProvider {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  auth_style: AuthStyle;
  chat_path: string;
  notes: string | null;
  proxy_urls: string[] | null;
  is_active: boolean;
  created_at: string;
}

interface KeyRef {
  provider_id: string;
  status: UpstreamStatus;
  is_active: boolean;
}

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function emptyCounts(): StatusCounts {
  return { healthy: 0, cooldown: 0, exhausted: 0, invalid: 0, total: 0 };
}

export default async function AdminProvidersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const page = parsePage(params.page);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  const { data, error, count } = await db
    .from("providers")
    .select(COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to)
    .returns<RawProvider[]>();

  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const rows = (data ?? []) as RawProvider[];
  const counts: Record<string, StatusCounts> = {};
  for (const row of rows) counts[row.id] = emptyCounts();

  if (rows.length > 0) {
    const { data: keys } = await db
      .from("upstream_keys")
      .select("provider_id, status, is_active")
      .in(
        "provider_id",
        rows.map((row) => row.id),
      )
      .returns<KeyRef[]>();

    for (const key of keys ?? []) {
      const bucket = counts[key.provider_id];
      if (!bucket) continue;
      if (STATUSES.includes(key.status)) bucket[key.status] += 1;
      bucket.total += 1;
    }
  }

  const providers: ProviderRow[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    base_url: row.base_url,
    auth_style: row.auth_style,
    chat_path: row.chat_path,
    notes: row.notes,
    proxy_urls: row.proxy_urls,
    is_active: row.is_active,
    counts: counts[row.id] ?? emptyCounts(),
  }));

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        A provider groups upstream keys behind one base URL and auth style.
        Models route to a provider&apos;s pool; only{" "}
        <span className="text-ok">healthy</span>, active keys serve traffic.
        Deleting a provider leaves its keys in the pool, unassigned.
      </p>

      {error && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load providers: {error.message}
        </Card>
      )}

      <ProviderTable providers={providers} total={total} />

      <Pager page={page} pages={pages} base="/admin/providers" />
    </div>
  );
}
