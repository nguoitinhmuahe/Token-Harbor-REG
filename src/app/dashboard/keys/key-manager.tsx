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
import { useI18n, type T } from "@/components/i18n-provider";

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
  failure?: (status: number) => string,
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
    throw new Error(
      readError(payload, failure ? failure(res.status) : `Request failed (${res.status}).`),
    );
  }
  return payload;
}

function formatCredits(value: number, locale: string): string {
  return value.toLocaleString(locale);
}

function formatUsd(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(4)}`;
}

function formatWhen(iso: string | null, t: T, locale: string): string {
  if (!iso) return t("keys.time.never");
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = Date.now() - then;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return t("keys.time.justNow");
  if (minutes < 60) return t("keys.time.minutes", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("keys.time.hours", { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("keys.time.days", { n: days });
  return new Date(then).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function QuotaMeter({
  used,
  limit,
  t,
  locale,
}: {
  used: number;
  limit: number | null;
  t: T;
  locale: string;
}) {
  if (limit === null) {
    return (
      <div className="min-w-40">
        <span className="text-[11.5px] text-muted">
          {t("keys.quota.unlimited")}
        </span>
        <p className="num mt-1 text-[11px] text-dim">
          {t("keys.quota.used", {
            used: formatCredits(used, locale),
            usd: formatUsd(used),
          })}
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
          {formatCredits(used, locale)} / {formatCredits(limit, locale)}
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
        {t("keys.quota.of", { used: formatUsd(used), limit: formatUsd(limit) })}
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
  const { t } = useI18n();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={
        active
          ? t("keys.toggle.disable", { name: label })
          : t("keys.toggle.enable", { name: label })
      }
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
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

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
      setFormError(t("keys.err.name"));
      return;
    }

    let quotaLimit: number | null = null;
    if (quota.trim() !== "") {
      const parsed = Number(quota);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        setFormError(t("keys.err.quota"));
        return;
      }
      quotaLimit = parsed;
    }

    const rpmLimit = rpm.trim() === "" ? 30 : Number(rpm);
    if (!Number.isInteger(rpmLimit) || rpmLimit < 1 || rpmLimit > 600) {
      setFormError(t("keys.err.rpm"));
      return;
    }

    setCreating(true);
    try {
      const payload = await send(
        "POST",
        "/api/user/keys",
        { name: trimmed, quota_limit: quotaLimit, rpm_limit: rpmLimit },
        (status) => t("keys.err.request", { status }),
      );
      if (typeof payload.key !== "string") {
        throw new Error(t("keys.err.noKey"));
      }
      setRevealed({ name: trimmed, key: payload.key });
      setCreateOpen(false);
      toast(t("keys.toast.created"));
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : t("keys.err.create"),
      );
    } finally {
      setCreating(false);
    }
  };

  const toggleKey = async (key: KeyRow) => {
    if (pendingId) return;
    setPendingId(key.id);
    try {
      await send(
        "PATCH",
        `/api/user/keys/${key.id}`,
        { is_active: !key.is_active },
        (status) => t("keys.err.request", { status }),
      );
      toast(key.is_active ? t("keys.toast.disabled") : t("keys.toast.enabled"));
      router.refresh();
    } catch (error) {
      toast(
        error instanceof Error ? error.message : t("keys.err.update"),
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
      await send(
        "DELETE",
        `/api/user/keys/${deleteTarget.id}`,
        undefined,
        (status) => t("keys.err.request", { status }),
      );
      toast(t("keys.toast.deleted", { name: deleteTarget.name }));
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : t("keys.err.delete"),
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">
            {t("keys.heading")}
          </h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {t("keys.headingHint")}
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={openCreate}>
          <Plus size={14} />
          {t("keys.create.cta")}
        </Button>
      </div>

      {keys.length === 0 ? (
        <Empty
          title={t("keys.empty.title")}
          hint={t("keys.empty.hint")}
          action={
            <Button variant="primary" size="sm" onClick={openCreate}>
              <Plus size={14} />
              {t("keys.create.cta")}
            </Button>
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>{t("keys.table.name")}</Th>
              <Th>{t("keys.table.key")}</Th>
              <Th>{t("keys.table.quota")}</Th>
              <Th className="text-right">{t("keys.table.rpm")}</Th>
              <Th>{t("keys.table.active")}</Th>
              <Th>{t("keys.table.lastUsed")}</Th>
              <Th className="text-right">{t("keys.table.actions")}</Th>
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
                      t={t}
                      locale={numLocale}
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
                        {key.is_active
                          ? t("keys.status.active")
                          : t("keys.status.off")}
                      </Badge>
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-[11.5px] text-dim">
                    {formatWhen(key.last_used_at, t, numLocale)}
                  </Td>
                  <Td className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t("keys.delete.aria", { name: key.name })}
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
        title={t("keys.create.title")}
        onClose={closeCreate}
        width="md"
      >
        <form onSubmit={(event) => void createKey(event)} className="space-y-3">
          <div>
            <Label htmlFor="key-name">{t("keys.create.name")}</Label>
            <Input
              id="key-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("keys.create.namePlaceholder")}
              maxLength={60}
              autoFocus
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="key-quota">{t("keys.create.quota")}</Label>
              <Input
                id="key-quota"
                value={quota}
                onChange={(event) => setQuota(event.target.value)}
                placeholder={t("keys.create.quotaPlaceholder")}
                inputMode="numeric"
              />
              <p className="mt-1 text-[11px] text-dim">
                {t("keys.create.quotaHint")}
              </p>
            </div>
            <div>
              <Label htmlFor="key-rpm">{t("keys.create.rpm")}</Label>
              <Input
                id="key-rpm"
                value={rpm}
                onChange={(event) => setRpm(event.target.value)}
                inputMode="numeric"
              />
              <p className="mt-1 text-[11px] text-dim">
                {t("keys.create.rpmHint")}
              </p>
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
              {t("keys.cancel")}
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={creating}>
              {t("keys.create.submit")}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={revealed !== null}
        title={t("keys.created.title")}
        onClose={() => setRevealed(null)}
        width="md"
      >
        {revealed && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              {t("keys.revealed.intro", { name: revealed.name })}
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
              <span>{t("keys.revealed.warn")}</span>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="primary"
                onClick={() => setRevealed(null)}
              >
                {t("keys.revealed.done")}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title={t("keys.delete.title")}
        onClose={closeDelete}
        width="sm"
      >
        {deleteTarget && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              {t("keys.delete.body", {
                name: deleteTarget.name,
                key: deleteTarget.key_display,
              })}
            </p>
            <p className="text-[11.5px] text-dim">{t("keys.delete.note")}</p>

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
                {t("keys.cancel")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={deleting}
                onClick={() => void confirmDelete()}
              >
                <Trash2 size={14} />
                {t("keys.delete.cta")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
