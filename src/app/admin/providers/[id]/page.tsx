import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE, type Provider, type UpstreamKey } from "@/lib/types";
import { Card } from "@/components/ui/card";
import { Pager } from "@/components/ui/misc";
import { ProviderKeys } from "./provider-keys";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Provider detail" };

export default async function ProviderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  await requireAdmin();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const requestedPage = Number(query.page ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
    && requestedPage <= Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)
    ? requestedPage : 1;
  const db = createServiceClient();
  const [providerResult, keysResult] = await Promise.all([
    db.from("providers")
      .select("id, name, slug, base_url, auth_style, chat_path, notes, is_active, created_at")
      .eq("id", id).maybeSingle<Provider>(),
    db.from("upstream_keys")
      .select("id, label, api_key, is_active, status, req_used, error_count", { count: "exact" })
      .eq("provider_id", id)
      .order("created_at", { ascending: false }).order("id", { ascending: true })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)
      .returns<Pick<UpstreamKey, "id" | "label" | "api_key" | "is_active" | "status" | "req_used" | "error_count">[]>(),
  ]);
  if (providerResult.error || keysResult.error) {
    return <Card role="alert">Could not load the provider. Please try again.</Card>;
  }
  const provider = providerResult.data;
  if (!provider) notFound();
  const total = keysResult.count ?? 0;
  const keys = (keysResult.data ?? []).map(({ api_key, ...key }) => ({
    ...key, tail: api_key.length > 8 ? api_key.slice(-8) : "",
  }));

  return (
    <div className="space-y-4">
      <Link href="/admin/providers" className="text-[12px] text-muted hover:text-mint">Back to providers</Link>
      <Card>
        <h1 className="text-lg font-semibold">{provider.name}</h1>
        <dl className="mt-3 grid gap-2 break-words text-[12px] sm:grid-cols-2">
          <div><dt className="text-muted">Slug</dt><dd>{provider.slug}</dd></div>
          <div><dt className="text-muted">Availability</dt><dd>{provider.is_active ? "Active" : "Disabled"}</dd></div>
          <div><dt className="text-muted">Base URL</dt><dd className="font-mono">{provider.base_url}</dd></div>
          <div><dt className="text-muted">Authentication / chat path</dt><dd>{provider.auth_style} · {provider.chat_path}</dd></div>
        </dl>
        {provider.notes ? <p className="mt-3 whitespace-pre-wrap text-[12px] text-muted">{provider.notes}</p> : null}
      </Card>
      <ProviderKeys providerId={id} keys={keys} total={total} baseUrl={provider.base_url} />
      <Pager page={page} pages={Math.max(1, Math.ceil(total / PAGE_SIZE))} base={`/admin/providers/${id}`} />
    </div>
  );
}
