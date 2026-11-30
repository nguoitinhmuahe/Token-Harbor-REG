import type { Metadata } from "next";
import { createServiceClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/auth";
import { formatVnd } from "@/lib/vnd";
import { PAGE_SIZE } from "@/lib/types";
import { Badge, Card, Empty, Pager, TableWrap, Td, Th } from "@/components/ui";
import { CodeGenerator } from "./code-generator";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Redemption codes",
  description: "Generate wallet and credit redemption codes and review issued inventory.",
};

interface CodeRow {
  id: string;
  code: string;
  kind: "wallet" | "credits";
  credits: number;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  created_at: string;
}

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

function formatWhen(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export default async function AdminCodesPage({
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
    .from("redemption_codes")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, to);

  const codes = (data ?? []) as CodeRow[];
  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      <Card>
        <CodeGenerator />
      </Card>

      <Card>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[13px] font-semibold tracking-tight">
              Issued codes
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              Redemption increments usage atomically; exhausted codes stay listed
              for audit.
            </p>
          </div>
          <Badge tone="neutral">{total.toLocaleString("en-US")} total</Badge>
        </div>

        {error ? (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2.5 text-[12.5px] text-bad">
            Could not load codes: {error.message}
          </div>
        ) : codes.length === 0 ? (
          <Empty
            title="No codes issued"
            hint="Generate a batch above and hand the codes out."
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Code</Th>
                <Th>Kind</Th>
                <Th className="text-right">Value</Th>
                <Th className="text-right">Used</Th>
                <Th>Max uses</Th>
                <Th>Expires</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody>
              {codes.map((row) => {
                const exhausted = row.used_count >= row.max_uses;
                return (
                  <tr key={row.id} className="hover:bg-panel-2/40">
                    <Td>
                      <code className="font-mono text-[12px] text-mint">
                        {row.code}
                      </code>
                    </Td>
                    <Td>{row.kind}</Td>
                    <Td className="num text-right">
                      {row.kind === "wallet" ? formatVnd(row.credits) : `${row.credits.toLocaleString("en-US")} credits`}
                    </Td>
                    <Td className="num text-right text-muted">
                      {row.used_count.toLocaleString("en-US")}
                    </Td>
                    <Td>
                      <Badge tone={exhausted ? "bad" : "neutral"}>
                        {exhausted ? "exhausted" : row.max_uses}
                      </Badge>
                    </Td>
                    <Td className="whitespace-nowrap text-muted">
                      {formatWhen(row.expires_at)}
                    </Td>
                    <Td className="whitespace-nowrap text-dim">
                      {formatWhen(row.created_at)}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Pager page={page} pages={pages} base="/admin/codes" />
    </div>
  );
}
