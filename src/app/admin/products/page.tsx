import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import { Card, Pager } from "@/components/ui";
import { ProductTable, type ProductRow } from "./product-editor";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Products",
  description:
    "Curate the shop catalogue: packs, pricing, badges and feature lists.",
};

const COLUMNS =
  "id, slug, name, category, credits, price_vnd, list_price_vnd, badge, blurb, features, is_active, sort, created_at";

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

export default async function AdminProductsPage({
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
    .from("products")
    .select(COLUMNS, { count: "exact" })
    .order("sort", { ascending: true })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to)
    .returns<ProductRow[]>();

  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Shop packs are priced in VND and mint credits when bought from a wallet.
        Deactivating hides a product without losing its history; deleting is
        final. Leave <span className="text-dim">list price</span> empty when a
        pack has no crossed-out price.
      </p>

      {error ? (
        <Card className="border-bad/30 bg-bad/10 text-[12.5px] text-bad">
          Could not load products: {error.message}
        </Card>
      ) : (
        <ProductTable products={(data ?? []) as ProductRow[]} total={total} />
      )}

      <Pager page={page} pages={pages} base="/admin/products" />
    </div>
  );
}
