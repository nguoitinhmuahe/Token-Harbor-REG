import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { PAGE_SIZE } from "@/lib/types";
import { Card, Pager } from "@/components/ui";
import { KeyManager, type KeyRow } from "./key-manager";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "API keys",
  description:
    "Create, scope and revoke API keys that authenticate requests to the gateway.",
};

const KEY_COLUMNS =
  "id, name, key_display, quota_limit, credits_used, rpm_limit, is_active, last_used_at, created_at";

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

export default async function KeysPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { userId } = await requireUser();
  const params = await searchParams;
  const page = parsePage(params.page);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const supabase = await createSupabaseServer();
  const { data, error, count } = await supabase
    .from("api_keys")
    .select(KEY_COLUMNS, { count: "exact" })
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .range(from, to);

  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const keys = (data ?? []) as KeyRow[];

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-muted">
        Keys authenticate <code className="font-mono text-dim">Authorization: Bearer</code>{" "}
        requests to the gateway. The full secret is shown once, at creation.
      </p>

      <Card>
        {error ? (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2.5 text-[12.5px] text-bad">
            Could not load keys: {error.message}
          </div>
        ) : (
          <KeyManager keys={keys} />
        )}
      </Card>

      <Pager page={page} pages={pages} base="/dashboard/keys" />
    </div>
  );
}
