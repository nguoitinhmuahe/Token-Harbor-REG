"use client";

import { Fragment, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronRight, Copy, RefreshCw, Search } from "lucide-react";
import type { Endpoint } from "@/lib/types";
import {
  Badge,
  Button,
  cn,
  Empty,
  Input,
  Pager,
  Select,
  TableWrap,
  Tabs,
  Td,
  Th,
} from "@/components/ui";

export interface UsageRow {
  id: number;
  endpoint: Endpoint;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  credits_charged: number;
  status_code: number;
  latency_ms: number;
  created_at: string;
}

type EndpointFilter = "all" | Endpoint;

const ENDPOINT_TABS: Array<{ value: EndpointFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
];

const SORTS = [
  { value: "time", label: "Newest first" },
  { value: "latency", label: "Slowest first" },
  { value: "credits", label: "Most credits" },
] as const;

type SortKey = (typeof SORTS)[number]["value"];

const WHEN_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${WHEN_FORMAT.format(date)} UTC`;
}

function formatLatency(ms: number): string {
  if (ms <= 0) return "—";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function statusTone(code: number): "ok" | "warn" | "bad" {
  if (code >= 200 && code < 300) return "ok";
  if (code === 429) return "warn";
  return "bad";
}

function latencyClass(ms: number): string {
  if (ms <= 0) return "text-dim";
  if (ms >= 5000) return "text-bad";
  if (ms >= 2000) return "text-warn";
  return "text-muted";
}

function usd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(6)}`;
}

export function UsageTable({
  rows,
  page,
  pages,
  total,
}: {
  rows: UsageRow[];
  page: number;
  pages: number;
  total: number;
}) {
  const router = useRouter();
  const [endpoint, setEndpoint] = useState<EndpointFilter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("time");
  const [openId, setOpenId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const copyTimer = useRef<number | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (endpoint !== "all" && row.endpoint !== endpoint) return false;
      if (needle === "") return true;
      return (
        row.model.toLowerCase().includes(needle) ||
        String(row.status_code).includes(needle)
      );
    });
    if (sort === "latency") {
      return [...filtered].sort((a, b) => b.latency_ms - a.latency_ms);
    }
    if (sort === "credits") {
      return [...filtered].sort((a, b) => b.credits_charged - a.credits_charged);
    }
    return filtered;
  }, [rows, endpoint, query, sort]);

  const firstShown = rows.length === 0 ? 0 : (page - 1) * 20 + 1;
  const lastShown = rows.length === 0 ? 0 : firstShown + rows.length - 1;

  function toggleRow(id: number) {
    setOpenId((current) => (current === id ? null : id));
  }

  async function copyRow(row: UsageRow) {
    const payload = {
      request_id: row.id,
      time: row.created_at,
      endpoint: row.endpoint,
      model: row.model,
      prompt_tokens: row.prompt_tokens,
      completion_tokens: row.completion_tokens,
      total_tokens: row.prompt_tokens + row.completion_tokens,
      credits_charged: row.credits_charged,
      status_code: row.status_code,
      latency_ms: row.latency_ms,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedId(row.id);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1400);
    } catch {
      setCopiedId(null);
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dim"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by model or status"
              aria-label="Filter requests"
              className="h-8 w-full pl-8 text-[12px] sm:w-56"
            />
          </div>
          <Tabs
            value={endpoint}
            onChange={setEndpoint}
            items={ENDPOINT_TABS}
            className="self-start"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="usage-sort">
            Sort requests
          </label>
          <Select
            id="usage-sort"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            className="h-8 w-36 text-[12px]"
          >
            {SORTS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Button
            variant="ghost"
            size="sm"
            loading={refreshing}
            onClick={() => startRefresh(() => router.refresh())}
            aria-label="Refresh requests"
          >
            {!refreshing && <RefreshCw size={14} />}
            Refresh
          </Button>
        </div>
      </div>

      <p className="mb-2 text-[11.5px] text-dim">
        {rows.length === 0
          ? `Page ${page} of ${pages}`
          : `Showing ${firstShown}–${lastShown} of ${total.toLocaleString("en-US")}`}
        {visible.length !== rows.length &&
          ` · ${visible.length} match${visible.length === 1 ? "" : "es"} on this page`}
      </p>

      {visible.length === 0 ? (
        <Empty
          title={rows.length === 0 ? "No requests on this page" : "No matching requests"}
          hint={
            rows.length === 0
              ? "This page is past the end of your log. Jump back to the newest requests."
              : "Clear the filter to see every request on this page."
          }
          action={
            rows.length === 0 ? (
              <Link
                href="/dashboard/usage"
                className="text-[12px] text-mint hover:underline"
              >
                Back to page 1
              </Link>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setEndpoint("all");
                }}
              >
                Clear filters
              </Button>
            )
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th className="w-10" />
              <Th>Time</Th>
              <Th>Model</Th>
              <Th>Endpoint</Th>
              <Th className="text-right">Tokens in</Th>
              <Th className="text-right">Tokens out</Th>
              <Th className="text-right">Credits</Th>
              <Th>Status</Th>
              <Th className="text-right">Latency</Th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const open = openId === row.id;
              return (
                <Fragment key={row.id}>
                  <tr
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => toggleRow(row.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        toggleRow(row.id);
                      }
                    }}
                    className={cn(
                      "cursor-pointer outline-none hover:bg-panel-2/60 focus-visible:bg-panel-2/60",
                      open && "bg-panel-2/40",
                    )}
                  >
                    <Td className="w-10">
                      <ChevronRight
                        size={14}
                        className={cn(
                          "text-dim transition-transform",
                          open && "rotate-90 text-muted",
                        )}
                      />
                    </Td>
                    <Td className="whitespace-nowrap text-muted">
                      {formatWhen(row.created_at)}
                    </Td>
                    <Td className="font-mono text-[12px]">{row.model}</Td>
                    <Td>
                      <Badge tone={row.endpoint === "openai" ? "mint" : "violet"}>
                        {row.endpoint === "openai" ? "OpenAI" : "Anthropic"}
                      </Badge>
                    </Td>
                    <Td className="num text-right text-muted">
                      {row.prompt_tokens.toLocaleString("en-US")}
                    </Td>
                    <Td className="num text-right">
                      {row.completion_tokens.toLocaleString("en-US")}
                    </Td>
                    <Td className="num text-right text-muted">
                      {row.credits_charged.toLocaleString("en-US")}
                    </Td>
                    <Td>
                      <Badge tone={statusTone(row.status_code)}>
                        {row.status_code}
                      </Badge>
                    </Td>
                    <Td
                      className={cn(
                        "num whitespace-nowrap text-right text-[12px]",
                        latencyClass(row.latency_ms),
                      )}
                    >
                      {formatLatency(row.latency_ms)}
                    </Td>
                  </tr>
                  {open && (
                    <tr className="bg-panel-2/40">
                      <Td />
                      <Td colSpan={8}>
                        <div className="flex flex-col gap-3 py-1 md:flex-row md:items-center md:justify-between">
                          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[11.5px] sm:grid-cols-4">
                            <div>
                              <dt className="text-dim">Request</dt>
                              <dd className="num font-mono text-muted">
                                #{row.id}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-dim">Total tokens</dt>
                              <dd className="num">
                                {(
                                  row.prompt_tokens + row.completion_tokens
                                ).toLocaleString("en-US")}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-dim">Cost</dt>
                              <dd className="num">{usd(row.credits_charged)}</dd>
                            </div>
                            <div>
                              <dt className="text-dim">Rate</dt>
                              <dd className="num">
                                {row.prompt_tokens + row.completion_tokens > 0
                                  ? `${(
                                      (row.completion_tokens /
                                        (row.prompt_tokens +
                                          row.completion_tokens)) *
                                      100
                                    ).toFixed(1)}% out`
                                  : "—"}
                              </dd>
                            </div>
                          </dl>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={(event) => {
                              event.stopPropagation();
                              void copyRow(row);
                            }}
                          >
                            {copiedId === row.id ? (
                              <Check size={13} className="text-ok" />
                            ) : (
                              <Copy size={13} />
                            )}
                            {copiedId === row.id ? "Copied" : "Copy JSON"}
                          </Button>
                        </div>
                      </Td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      <Pager page={page} pages={pages} base="/dashboard/usage" />
    </div>
  );
}
