import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import { Card, Pager } from "@/components/ui";
import {
  ModelTable,
  type KeyOption,
  type ModelRow,
  type ProviderOption,
} from "./editor";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Models",
  description:
    "Route public model aliases to a provider pool or a single pinned upstream key.",
};

const COLUMNS =
  "id, alias, name, provider_id, upstream_key_id, upstream_model, context_window, price_in_per_mtok, price_out_per_mtok, is_active, sort, created_at, providers(name), upstream_keys(label)";

interface Relation {
  name?: string | null;
  label?: string | null;
}

interface RawModel {
  id: string;
  alias: string;
  name: string;
  provider_id: string | null;
  upstream_key_id: string | null;
  upstream_model: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
  is_active: boolean;
  sort: number;
  created_at: string;
  providers: Relation | Relation[] | null;
  upstream_keys: Relation | Relation[] | null;
}

function one(relation: Relation | Relation[] | null): Relation | null {
  if (!relation) return null;
  return Array.isArray(relation) ? (relation[0] ?? null) : relation;
}

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

export default async function AdminModelsPage({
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
  const [listResult, providersResult, keysResult] = await Promise.all([
    db
      .from("models")
      .select(COLUMNS, { count: "exact" })
      .order("sort", { ascending: true })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to)
      .returns<RawModel[]>(),
    db
      .from("providers")
      .select("id, name")
      .order("name", { ascending: true })
      .limit(500)
      .returns<ProviderOption[]>(),
    db
      .from("upstream_keys")
      .select("id, label, provider_id")
      .order("created_at", { ascending: false })
      .limit(1000)
      .returns<KeyOption[]>(),
  ]);

  const { data, error, count } = listResult;
  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const models: ModelRow[] = ((data ?? []) as RawModel[]).map((row) => {
    const provider = one(row.providers);
    const key = one(row.upstream_keys);
    return {
      id: row.id,
      alias: row.alias,
      name: row.name,
      provider_id: row.provider_id,
      provider_name: provider?.name ?? null,
      upstream_key_id: row.upstream_key_id,
      key_label: key?.label ?? null,
      upstream_model: row.upstream_model,
      context_window: row.context_window,
      price_in_per_mtok: row.price_in_per_mtok,
      price_out_per_mtok: row.price_out_per_mtok,
      is_active: row.is_active,
      sort: row.sort,
    };
  });

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        A model alias routes to its provider&apos;s pool, or to a single{" "}
        <span className="text-violet">pinned key</span>. With no provider it may
        use any <span className="text-ok">healthy</span> key. Prices are credits
        per million tokens.
      </p>

      {error && (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load models: {error.message}
        </Card>
      )}

      <ModelTable
        models={models}
        providers={providersResult.data ?? []}
        keys={keysResult.data ?? []}
        total={total}
      />

      <Pager page={page} pages={pages} base="/admin/models" />
    </div>
  );
}
