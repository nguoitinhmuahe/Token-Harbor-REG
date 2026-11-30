"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Plus, ShieldAlert, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  CopyButton,
  Empty,
  Input,
  Label,
  Modal,
  TableWrap,
  Td,
  Th,
  cn,
} from "@/components/ui";
import { useToast } from "@/components/toast";

export interface KeyRow {
  id: string;
  name: string;
  key_display: string;
  quota_limit: number | null;
  credits_used: number;
  rpm_limit: number;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

type Payload = Record<string, unknown>;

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

function formatCredits(value: number): string {
  return value.toLocaleString("en-US");
}

function formatUsd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(4)}`;
}

function formatWhen(iso: string | null): string {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = Date.now() - then;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function QuotaMeter({
  used,
  limit,
}: {
  used: number;
  limit: number | null;
}) {
  if (limit === null) {
    return (
      <div className="min-w-40">
        <span className="text-[11.5px] text-muted">unlimited</span>
        <p className="num mt-1 text-[11px] text-dim">
          {formatCredits(used)} used · ≈{formatUsd(used)}
        </p>
      </div>
    );
  }

  const ratio = limit > 0 ? used / limit : 1;
  const pct = Math.min(100, Math.max(0, ratio * 100));
  const barTone =
    pct >= 90 ? "bg-bad" : pct >= 70 ? "bg-warn" : "bg-mint";

  return (
    <div className="min-w-40">
      <div className="num flex items-baseline justify-between gap-2 text-[11.5px]">
        <span className="text-muted">
          {formatCredits(used)} / {formatCredits(limit)}
        </span>
        <span
          className={cn(
            "text-[11px]",
            pct >= 90 ? "text-bad" : pct >= 70 ? "text-warn" : "text-dim",
          )}
        >
          {pct.toFixed(0)}%
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-panel-2">
        <div
          className={cn("h-full rounded-full", barTone)}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="num mt-1 text-[11px] text-dim">
        ≈{formatUsd(used)} of {formatUsd(limit)}
      </p>
    </div>
  );
}

function ActiveSwitch({
  active,
  busy,
  onToggle,
  label,
}: {
  active: boolean;
  busy: boolean;
  onToggle: () => void;
  label: string;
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
        active
          ? "border-mint/50 bg-mint/30"
          : "border-line bg-panel-2",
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

export function KeyManager({ keys }: { keys: KeyRow[] }) {
  const router = useRouter();
  const toast = useToast();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [quota, setQuota] = useState("");
  const [rpm, setRpm] = useState("30");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [revealed, setRevealed] = useState<{ name: string; key: string } | null>(
    null,
  );

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KeyRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openCreate = () => {
    setName("");
    setQuota("");
    setRpm("30");
    setFormError(null);
    setCreateOpen(true);
  };

  const closeCreate = () => {
    if (creating) return;
    setCreateOpen(false);
    setFormError(null);
  };

  const createKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 60) {
      setFormError("Name must be between 1 and 60 characters.");
      return;
    }

    let quotaLimit: number | null = null;
    if (quota.trim() !== "") {
      const parsed = Number(quota);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        setFormError("Quota must be a positive whole number of credits.");
        return;
      }
      quotaLimit = parsed;
    }

    const rpmLimit = rpm.trim() === "" ? 30 : Number(rpm);
    if (!Number.isInteger(rpmLimit) || rpmLimit < 1 || rpmLimit > 600) {
      setFormError("RPM limit must be a whole number between 1 and 600.");
      return;
    }

    setCreating(true);
    try {
      const payload = await send("POST", "/api/user/keys", {
        name: trimmed,
        quota_limit: quotaLimit,
        rpm_limit: rpmLimit,
      });
      if (typeof payload.key !== "string") {
        throw new Error("The server did not return the new key.");
      }
      setRevealed({ name: trimmed, key: payload.key });
      setCreateOpen(false);
      toast("API key created.");
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not create the key.",
      );
    } finally {
      setCreating(false);
    }
  };

  const toggleKey = async (key: KeyRow) => {
    if (pendingId) return;
    setPendingId(key.id);
    try {
      await send("PATCH", `/api/user/keys/${key.id}`, {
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

  const openDelete = (key: KeyRow) => {
    setDeleteError(null);
    setDeleteTarget(key);
  };

  const closeDelete = () => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await send("DELETE", `/api/user/keys/${deleteTarget.id}`);
      toast(`Deleted ${deleteTarget.name}.`);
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

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">Your keys</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Limits apply per key: rpm caps requests per minute, quota caps total
            credits.
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={openCreate}>
          <Plus size={14} />
          Create key
        </Button>
      </div>

      {keys.length === 0 ? (
        <Empty
          title="No API keys yet"
          hint="Create a key to authenticate requests. You can set a credit quota and an rpm limit per key."
          action={
            <Button variant="primary" size="sm" onClick={openCreate}>
              <Plus size={14} />
              Create key
            </Button>
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Key</Th>
              <Th>Quota</Th>
              <Th className="text-right">RPM</Th>
              <Th>Active</Th>
              <Th>Last used</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => {
              const busy = pendingId === key.id;
              return (
                <tr key={key.id} className="hover:bg-panel-2/40">
                  <Td>
                    <div className="flex items-center gap-2">
                      <KeyRound size={14} className="shrink-0 text-dim" />
                      <span className="max-w-44 truncate font-medium">
                        {key.name}
                      </span>
                    </div>
                  </Td>
                  <Td>
                    <code className="whitespace-nowrap font-mono text-[11.5px] text-muted">
                      {key.key_display}
                    </code>
                  </Td>
                  <Td>
                    <QuotaMeter
                      used={key.credits_used}
                      limit={key.quota_limit}
                    />
                  </Td>
                  <Td className="num text-right text-muted">{key.rpm_limit}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <ActiveSwitch
                        active={key.is_active}
                        busy={busy}
                        label={key.name}
                        onToggle={() => void toggleKey(key)}
                      />
                      <Badge tone={key.is_active ? "ok" : "neutral"}>
                        {key.is_active ? "active" : "off"}
                      </Badge>
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-[11.5px] text-dim">
                    {formatWhen(key.last_used_at)}
                  </Td>
                  <Td className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete ${key.name}`}
                      onClick={() => openDelete(key)}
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

      <Modal
        open={createOpen}
        title="Create API key"
        onClose={closeCreate}
        width="md"
      >
        <form onSubmit={(event) => void createKey(event)} className="space-y-3">
          <div>
            <Label htmlFor="key-name">Name</Label>
            <Input
              id="key-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. production-agent"
              maxLength={60}
              autoFocus
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="key-quota">Quota (credits, optional)</Label>
              <Input
                id="key-quota"
                value={quota}
                onChange={(event) => setQuota(event.target.value)}
                placeholder="unlimited"
                inputMode="numeric"
              />
              <p className="mt-1 text-[11px] text-dim">
                1,000,000 credits = $1. Leave blank for no cap.
              </p>
            </div>
            <div>
              <Label htmlFor="key-rpm">Requests per minute</Label>
              <Input
                id="key-rpm"
                value={rpm}
                onChange={(event) => setRpm(event.target.value)}
                inputMode="numeric"
              />
              <p className="mt-1 text-[11px] text-dim">1–600, default 30.</p>
            </div>
          </div>

          {formError && (
            <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={closeCreate}
              disabled={creating}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={creating}>
              Create key
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={revealed !== null}
        title="Key created — copy it now"
        onClose={() => setRevealed(null)}
        width="md"
      >
        {revealed && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              Full key for <span className="font-medium text-fg">{revealed.name}</span>:
            </p>
            <div className="rounded-lg border border-mint/30 bg-mint/10 p-3">
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all font-mono text-[12.5px] text-mint">
                  {revealed.key}
                </code>
                <CopyButton value={revealed.key} variant="primary" />
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-[12px] text-warn">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" />
              <span>
                This is the only time the full key is shown. Store it now — it
                cannot be retrieved again after closing this dialog.
              </span>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                onClick={() => setRevealed(null)}
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title="Delete API key"
        onClose={closeDelete}
        width="sm"
      >
        {deleteTarget && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              Delete <span className="font-medium text-fg">{deleteTarget.name}</span> (
              <code className="font-mono text-[11.5px]">
                {deleteTarget.key_display}
              </code>
              )? Requests using it will start failing immediately.
            </p>
            <p className="text-[11.5px] text-dim">
              Historical usage logs keep their token counts; the key link on
              those rows is cleared.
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
                onClick={closeDelete}
                disabled={deleting}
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
    </>
  );
}
