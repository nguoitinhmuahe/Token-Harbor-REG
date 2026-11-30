"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  Server,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Input,
  Label,
  Modal,
  Spinner,
  TableWrap,
  Td,
  Textarea,
  Th,
  cn,
} from "@/components/ui";
import { useToast } from "@/components/toast";
import type { UpstreamStatus } from "@/lib/types";

export interface PoolKey {
  id: string;
  label: string;
  base_url: string;
  quota_check_url: string | null;
  tail: string;
  is_active: boolean;
  status: UpstreamStatus;
  req_used: number;
  error_count: number;
  cooldown_until: string | null;
  last_checked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface TestResult {
  id: string;
  label: string;
  status: UpstreamStatus | null;
  http_status: number | null;
  detail: string;
}

type Payload = Record<string, unknown>;

const STATUS_TONE: Record<
  UpstreamStatus,
  "ok" | "warn" | "bad" | "violet" | "neutral"
> = {
  healthy: "ok",
  cooldown: "warn",
  exhausted: "violet",
  invalid: "bad",
};

const STATUSES: readonly UpstreamStatus[] = [
  "healthy",
  "cooldown",
  "exhausted",
  "invalid",
];

function isStatus(value: unknown): value is UpstreamStatus {
  return typeof value === "string" && STATUSES.includes(value as UpstreamStatus);
}

function readError(payload: Payload | null, fallback: string): string {
  const value = payload?.error;
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

async function send(
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: Payload,
): Promise<Payload> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  let payload: Payload | null = null;
  try {
    const raw: unknown = await res.json();
    if (typeof raw === "object" && raw !== null) payload = raw as Payload;
  } catch {
    payload = null;
  }

  if (!res.ok || payload?.ok !== true) {
    throw new Error(readError(payload, `Request failed (${res.status}).`));
  }
  return payload;
}

function readResults(payload: Payload): TestResult[] {
  const raw = payload.results;
  if (!Array.isArray(raw)) return [];
  const out: TestResult[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string") continue;
    // null status means the probe was inconclusive and the stored health was
    // left untouched.
    const status = isStatus(row.status) ? row.status : row.status === null ? null : undefined;
    if (status === undefined) continue;
    out.push({
      id: row.id,
      label: typeof row.label === "string" ? row.label : "",
      status,
      http_status: typeof row.http_status === "number" ? row.http_status : null,
      detail: typeof row.detail === "string" ? row.detail : "",
    });
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatWhen(iso: string | null): string {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const minutes = Math.floor((Date.now() - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function ActiveSwitch({
  active,
  busy,
  label,
  onToggle,
}: {
  active: boolean;
  busy: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={`${active ? "Disable" : "Enable"} ${label}`}
      disabled={busy}
      onClick={onToggle}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
        active ? "border-mint/50 bg-mint/30" : "border-line bg-panel-2",
        busy && "opacity-50",
      )}
    >
      <span
        className={cn(
          "inline-block size-3.5 rounded-full transition-transform",
          active ? "translate-x-[18px] bg-mint" : "translate-x-[3px] bg-dim",
        )}
      />
    </button>
  );
}

export function PoolManager({ keys }: { keys: PoolKey[] }) {
  const router = useRouter();
  const toast = useToast();

  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [quotaUrl, setQuotaUrl] = useState("");
  const [raw, setRaw] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [live, setLive] = useState<Record<string, TestResult>>({});

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PoolKey | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const pendingLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;

  const importKeys = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setImportError(null);

    const trimmedBase = baseUrl.trim();
    if (!trimmedBase) {
      setImportError("base_url is required.");
      return;
    }
    if (pendingLines === 0) {
      setImportError("Paste at least one key, one per line.");
      return;
    }

    setImporting(true);
    try {
      const payload = await send("POST", "/api/admin/upstream-keys", {
        base_url: trimmedBase,
        quota_check_url: quotaUrl.trim(),
        raw,
      });
      const inserted =
        typeof payload.inserted === "number" ? payload.inserted : 0;
      const skipped = typeof payload.skipped === "number" ? payload.skipped : 0;
      toast(
        skipped > 0
          ? `Imported ${inserted} keys, skipped ${skipped} duplicates.`
          : `Imported ${inserted} keys.`,
      );
      setRaw("");
      router.refresh();
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : "Could not import keys.",
      );
    } finally {
      setImporting(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setLive({});
    setProgress({ done: 0, total: 0 });
    try {
      const payload = await send("POST", "/api/admin/upstream-keys/test");
      const results = readResults(payload);
      setProgress({ done: 0, total: results.length });

      if (results.length === 0) {
        toast("No active keys to test.");
        return;
      }

      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        setLive((prev) => ({ ...prev, [result.id]: result }));
        setProgress({ done: index + 1, total: results.length });
        await sleep(28);
      }

      const healthy = results.filter((r) => r.status === "healthy").length;
      const unchanged = results.filter((r) => r.status === null).length;
      const failed = results.length - healthy - unchanged;
      const notes = [
        failed > 0 ? `${failed} need attention` : null,
        unchanged > 0 ? `${unchanged} inconclusive` : null,
      ].filter(Boolean);
      toast(
        notes.length > 0
          ? `Checked ${results.length} keys — ${notes.join(", ")}.`
          : `Checked ${results.length} keys — all healthy.`,
        failed > 0,
      );
      router.refresh();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Test run failed.", true);
    } finally {
      setTesting(false);
    }
  };

  const toggleKey = async (key: PoolKey) => {
    if (pendingId) return;
    setPendingId(key.id);
    try {
      await send("PATCH", `/api/admin/upstream-keys/${key.id}`, {
        is_active: !key.is_active,
      });
      toast(key.is_active ? "Key disabled." : "Key enabled.");
      router.refresh();
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "Could not update the key.",
        true,
      );
    } finally {
      setPendingId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await send("DELETE", `/api/admin/upstream-keys/${deleteTarget.id}`);
      toast(`Deleted key ${deleteTarget.tail}.`);
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete the key.",
      );
    } finally {
      setDeleting(false);
    }
  };

  const summary = Object.values(live).reduce(
    (acc, result) => {
      if (result.status === null) acc.unchanged += 1;
      else acc[result.status] += 1;
      return acc;
    },
    { healthy: 0, cooldown: 0, exhausted: 0, invalid: 0, unchanged: 0 },
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Bulk import"
          hint="Keys are dropped into the pool inactive-agnostic: one base URL applies to every pasted key."
        />
        <form onSubmit={(event) => void importKeys(event)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="pool-base">base_url</Label>
              <Input
                id="pool-base"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.openai.com/v1"
                spellCheck={false}
                className="font-mono text-[12px]"
              />
            </div>
            <div>
              <Label htmlFor="pool-quota">quota_check_url (optional)</Label>
              <Input
                id="pool-quota"
                value={quotaUrl}
                onChange={(event) => setQuotaUrl(event.target.value)}
                placeholder="https://api.openai.com/v1/me"
                spellCheck={false}
                className="font-mono text-[12px]"
              />
            </div>
          </div>

          <div>
            <Label htmlFor="pool-raw">Keys — one per line</Label>
            <Textarea
              id="pool-raw"
              value={raw}
              onChange={(event) => setRaw(event.target.value)}
              placeholder={"sk-proj-aaaaaaaa...\nsk-proj-bbbbbbbb...\nsk-proj-cccccccc..."}
              spellCheck={false}
              rows={6}
            />
            <p className="mt-1 text-[11px] text-dim">
              {pendingLines > 0
                ? `${pendingLines.toLocaleString("en-US")} key${pendingLines === 1 ? "" : "s"} queued · duplicates are skipped`
                : "Blank lines are ignored. Label defaults to the last 8 characters."}
            </p>
          </div>

          {importError && (
            <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
              {importError}
            </div>
          )}

          <div className="flex items-center justify-end">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              loading={importing}
              disabled={pendingLines === 0}
            >
              <Upload size={14} />
              Import {pendingLines > 0 ? pendingLines : ""} keys
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[13px] font-semibold tracking-tight">Pool</h2>
            <p className="mt-0.5 text-[12px] text-muted">
              {keys.length === 0
                ? "No keys on this page."
                : `${keys.length} key${keys.length === 1 ? "" : "s"} shown · checks run against every active key at once`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {testing && (
              <span className="num flex items-center gap-1.5 text-[11.5px] text-muted">
                <Spinner className="size-3.5" />
                {progress.total > 0
                  ? `${progress.done}/${progress.total}`
                  : "starting"}
              </span>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void runTest()}
              disabled={testing}
              loading={testing}
            >
              <Activity size={14} />
              Test / Sync all
            </Button>
          </div>
        </div>

        {testing && progress.total > 0 && (
          <div className="mb-3 h-1 overflow-hidden rounded-full bg-panel-2">
            <div
              className="h-full rounded-full bg-mint transition-[width] duration-150"
              style={{ width: `${(progress.done / progress.total) * 100}%` }}
            />
          </div>
        )}

        {Object.keys(live).length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[11.5px]">
            <span className="text-dim">last run:</span>
            {(
              [
                ["healthy", "ok"],
                ["cooldown", "warn"],
                ["exhausted", "violet"],
                ["invalid", "bad"],
                ["unchanged", "neutral"],
              ] as const
            ).map(([status, tone]) => (
              <Badge key={status} tone={tone}>
                {summary[status]} {status}
              </Badge>
            ))}
          </div>
        )}

        {keys.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line px-6 py-10 text-center">
            <Server size={18} className="mx-auto text-dim" />
            <p className="mt-2 text-[13px] font-medium">The pool is empty</p>
            <p className="mt-1 text-[12px] text-muted">
              Import upstream keys above, then run a check to establish health.
            </p>
          </div>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Key</Th>
                <Th>Base URL</Th>
                <Th>Status</Th>
                <Th className="text-right">Req</Th>
                <Th className="text-right">Errors</Th>
                <Th>Active</Th>
                <Th>Checked</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => {
                const result = live[key.id];
                const status = result?.status ?? key.status;
                const busy = pendingId === key.id;
                return (
                  <tr key={key.id} className="hover:bg-panel-2/40">
                    <Td>
                      <div className="flex items-center gap-2">
                        <Server size={14} className="shrink-0 text-dim" />
                        <code className="font-mono text-[11.5px] text-fg">
                          ····{key.tail}
                        </code>
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-dim">
                        {key.label}
                      </div>
                    </Td>
                    <Td>
                      <div className="max-w-52 truncate font-mono text-[11px] text-muted">
                        {key.base_url}
                      </div>
                      {key.quota_check_url && (
                        <div className="max-w-52 truncate text-[10.5px] text-dim">
                          quota: {key.quota_check_url}
                        </div>
                      )}
                    </Td>
                    <Td>
                      <Badge tone={STATUS_TONE[status]}>{status}</Badge>
                      {result?.detail && (
                        <div
                          className="mt-0.5 max-w-48 truncate text-[10.5px] text-dim"
                          title={result.detail}
                        >
                          {result.detail}
                        </div>
                      )}
                    </Td>
                    <Td className="num text-right text-muted">
                      {key.req_used.toLocaleString("en-US")}
                    </Td>
                    <Td
                      className={cn(
                        "num text-right",
                        key.error_count > 0 ? "text-bad" : "text-muted",
                      )}
                    >
                      {key.error_count.toLocaleString("en-US")}
                    </Td>
                    <Td>
                      <ActiveSwitch
                        active={key.is_active}
                        busy={busy}
                        label={key.tail}
                        onToggle={() => void toggleKey(key)}
                      />
                    </Td>
                    <Td className="whitespace-nowrap text-[11px] text-dim">
                      {formatWhen(key.last_checked_at)}
                    </Td>
                    <Td className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete key ${key.tail}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(key);
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Modal
        open={deleteTarget !== null}
        title="Delete upstream key"
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        width="sm"
      >
        {deleteTarget && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              Remove key{" "}
              <code className="font-mono text-[11.5px] text-fg">
                ····{deleteTarget.tail}
              </code>{" "}
              from the pool? In-flight routing picks the next key immediately.
            </p>
            <p className="text-[11.5px] text-dim">
              Historical usage logs keep their counters; their upstream link is
              set to null.
            </p>

            {deleteError && (
              <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
                {deleteError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={deleting}
                onClick={() => void confirmDelete()}
              >
                <Trash2 size={14} />
                Delete key
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
