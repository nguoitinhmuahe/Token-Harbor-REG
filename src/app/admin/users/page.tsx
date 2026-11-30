import type { Metadata } from "next";
import { Search } from "lucide-react";
import { createServiceClient } from "@/lib/supabase/server";
import { usdFromCredits } from "@/lib/models";
import { PAGE_SIZE } from "@/lib/types";
import type { Profile } from "@/lib/types";
import {
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Pager,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";
import { UserActions } from "./user-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Users",
  description: "Search accounts, adjust credit balances and ban or unban users.",
};

type UserRow = Pick<
  Profile,
  "id" | "email" | "role" | "balance_credits" | "is_banned" | "created_at"
>;

function parsePage(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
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
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const page = parsePage(params.page);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const db = createServiceClient();
  let query = db
    .from("profiles")
    .select(
      "id, email, role, balance_credits, is_banned, created_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(from, to);

  if (q) query = query.ilike("email", `%${escapeLike(q)}%`);

  const { data, error, count } = await query;
  const users = (data ?? []) as UserRow[];
  const total = count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <form action="/admin/users" method="get" className="flex gap-2">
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
        {q && (
          <a
            href="/admin/users"
            className="inline-flex h-10 items-center rounded-lg px-3 text-[12px] text-muted hover:text-fg"
          >
            Clear
          </a>
        )}
      </form>

      <Card>
        {error ? (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2.5 text-[12.5px] text-bad">
            Could not load users: {error.message}
          </div>
        ) : users.length === 0 ? (
          <Empty
            title={q ? `No users match "${q}"` : "No users yet"}
            hint={
              q
                ? "Try a shorter fragment of the email address."
                : "Accounts appear after their first sign-in."
            }
          />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Email</Th>
                <Th className="text-right">Balance</Th>
                <Th>Role</Th>
                <Th>Status</Th>
                <Th>Joined</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} className="hover:bg-panel-2/40">
                  <Td>
                    <span className="block max-w-64 truncate" title={user.email}>
                      {user.email}
                    </span>
                  </Td>
                  <Td className="num whitespace-nowrap text-right">
                    <span className="font-medium">
                      {usdFromCredits(user.balance_credits)}
                    </span>
                    <span className="ml-1.5 text-[11px] text-dim">
                      {user.balance_credits.toLocaleString("en-US")} cr
                    </span>
                  </Td>
                  <Td>
                    <Badge tone={user.role === "admin" ? "violet" : "neutral"}>
                      {user.role}
                    </Badge>
                  </Td>
                  <Td>
                    <Badge tone={user.is_banned ? "bad" : "ok"}>
                      {user.is_banned ? "banned" : "active"}
                    </Badge>
                  </Td>
                  <Td className="whitespace-nowrap text-dim">
                    {formatWhen(user.created_at)}
                  </Td>
                  <Td className="text-right">
                    <UserActions
                      userId={user.id}
                      email={user.email}
                      balance={user.balance_credits}
                      isBanned={user.is_banned}
                    />
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <div className="flex items-center justify-between">
        <span className="num text-[12px] text-dim">
          {total.toLocaleString("en-US")} user{total === 1 ? "" : "s"}
        </span>
        <Pager
          page={page}
          pages={pages}
          base="/admin/users"
          query={{ q: q || undefined }}
        />
      </div>
    </div>
  );
}
