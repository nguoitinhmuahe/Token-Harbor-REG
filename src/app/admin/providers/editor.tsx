"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Boxes,
  ChevronRight,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Label,
  Modal,
  Select,
  TableWrap,
  Td,
  Textarea,
  Th,
} from "@/components/ui";
import { useToast } from "@/components/toast";
import type { AuthStyle } from "@/lib/types";

export interface StatusCounts {
  healthy: number;
  cooldown: number;
  exhausted: number;
  invalid: number;
  total: number;
}

export interface ProviderRow {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  auth_style: AuthStyle;
  chat_path: string;
  notes: string | null;
  proxy_urls: string[] | null;
  is_active: boolean;
  counts: StatusCounts;
}

type Payload = Record<string, unknown>;
type Target = ProviderRow | "new";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 100;
const MAX_SLUG = 64;
const MAX_PATH = 200;
const MAX_NOTES = 2000;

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

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, "");
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function parseProxyUrls(value: string): string[] {
  return value
    .split(/[\r\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && isHttpUrl(entry));
}

function KeyCounts({ counts }: { counts: StatusCounts }) {
  return (
    <div className="num whitespace-nowrap text-[11.5px]">
      <span className="text-ok">{counts.healthy} healthy</span>
      <span className="text-dim"> / </span>
      <span className="text-warn">{counts.cooldown} cooling</span>
      {counts.exhausted > 0 && (
        <>
          <span className="text-dim"> / </span>
          <span className="text-violet">{counts.exhausted} drained</span>
        </>
      )}
      {counts.invalid > 0 && (
        <>
          <span className="text-dim"> / </span>
          <span className="text-bad">{counts.invalid} invalid</span>
        </>
      )}
      <span className="text-dim"> / </span>
      <span className="text-muted">{counts.total} total</span>
    </div>
  );
}

export function ProviderTable({
  providers,
  total,
}: {
  providers: ProviderRow[];
  total: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [target, setTarget] = useState<Target | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProviderRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await send("DELETE", `/api/admin/providers/${deleteTarget.id}`);
      toast(`Deleted provider ${deleteTarget.name}.`);
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete the provider.",
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">Providers</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {total === 0
              ? "No providers yet."
              : `${total.toLocaleString("en-US")} provider${total === 1 ? "" : "s"} · each holds its own upstream key pool`}
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
          <Plus size={14} />
          New provider
        </Button>
      </div>

      {providers.length === 0 ? (
        <Empty
          title="No providers on this page"
          hint="Add a provider to group upstream keys behind one base URL and auth style."
          action={
            <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
              <Plus size={14} />
              New provider
            </Button>
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Slug</Th>
              <Th>Base URL</Th>
              <Th>Auth</Th>
              <Th>Keys</Th>
              <Th>Active</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {providers.map((provider) => (
              <tr key={provider.id} className="hover:bg-panel-2/40">
                <Td>
                  <Link
                    href={`/admin/providers/${provider.id}`}
                    className="group inline-flex items-center gap-1 font-medium text-fg hover:text-mint"
                  >
                    <Boxes size={14} className="shrink-0 text-dim" />
                    {provider.name}
                    <ChevronRight
                      size={13}
                      className="text-dim transition-transform group-hover:translate-x-0.5"
                    />
                  </Link>
                </Td>
                <Td>
                  <code className="font-mono text-[11px] text-muted">
                    {provider.slug}
                  </code>
                </Td>
                <Td>
                  <div className="max-w-56 truncate font-mono text-[11px] text-muted">
                    {provider.base_url}
                  </div>
                </Td>
                <Td>
                  <code className="font-mono text-[11px] text-fg">
                    {provider.auth_style}
                  </code>
                </Td>
                <Td>
                  <KeyCounts counts={provider.counts} />
                </Td>
                <Td>
                  <Badge tone={provider.is_active ? "ok" : "neutral"}>
                    {provider.is_active ? "active" : "off"}
                  </Badge>
                </Td>
                <Td className="text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit ${provider.name}`}
                      onClick={() => setTarget(provider)}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete ${provider.name}`}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(provider);
                      }}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {target !== null && (
        <ProviderEditor
          key={target === "new" ? "new" : target.id}
          provider={target === "new" ? null : target}
          onClose={() => setTarget(null)}
          onSaved={() => {
            setTarget(null);
            router.refresh();
          }}
        />
      )}

      <Modal
        open={deleteTarget !== null}
        title="Delete provider"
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
              Delete provider{" "}
              <code className="font-mono text-[11.5px] text-fg">
                {deleteTarget.name}
              </code>
              ? Its {deleteTarget.counts.total.toLocaleString("en-US")} upstream
              key{deleteTarget.counts.total === 1 ? "" : "s"} become unassigned
              and keep serving on any healthy key.
            </p>
            <p className="text-[11.5px] text-dim">
              The keys stay in the pool; only their provider link is cleared.
              Models that pinned this provider fall back to any healthy key.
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
                Delete provider
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}

export function ProviderEditor({
  provider,
  onClose,
  onSaved,
}: {
  provider: ProviderRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(provider?.name ?? "");
  const [slug, setSlug] = useState(provider?.slug ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.base_url ?? "");
  const [chatPath, setChatPath] = useState(provider?.chat_path ?? "/chat/completions");
  const [authStyle, setAuthStyle] = useState<AuthStyle>(
    provider?.auth_style ?? "bearer",
  );
  const [notes, setNotes] = useState(provider?.notes ?? "");
  const [proxyUrls, setProxyUrls] = useState((provider?.proxy_urls ?? []).join("\n"));
  const [active, setActive] = useState(provider?.is_active ?? true);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > MAX_NAME) {
      setFormError(`Name is required (1-${MAX_NAME} characters).`);
      return;
    }

    const trimmedSlug = (slug.trim() || slugify(trimmedName)).toLowerCase();
    if (!SLUG_RE.test(trimmedSlug)) {
      setFormError(
        "Slug must be lowercase letters, digits and single hyphens (or blank to derive from the name).",
      );
      return;
    }

    const trimmedBase = baseUrl.trim();
    if (!isHttpUrl(trimmedBase)) {
      setFormError("Base URL must be a valid http(s) URL.");
      return;
    }

    const rawPath = chatPath.trim();
    if (/\s/.test(rawPath)) {
      setFormError("Chat path must not contain spaces.");
      return;
    }
    const normalizedPath =
      !rawPath
        ? "/chat/completions"
        : (rawPath.startsWith("/") ? rawPath : `/${rawPath}`).replace(/\/{2,}/g, "/");
    if (normalizedPath.length > MAX_PATH) {
      setFormError(`Chat path must be at most ${MAX_PATH} characters.`);
      return;
    }

    const trimmedNotes = notes.trim();
    if (trimmedNotes.length > MAX_NOTES) {
      setFormError(`Notes must be at most ${MAX_NOTES} characters.`);
      return;
    }

    const body = {
      name: trimmedName,
      slug: trimmedSlug,
      base_url: trimmedBase,
      chat_path: normalizedPath,
      auth_style: authStyle,
      notes: trimmedNotes || null,
      proxy_urls: parseProxyUrls(proxyUrls),
      is_active: active,
    };

    setSaving(true);
    try {
      if (provider) {
        await send("PATCH", `/api/admin/providers/${provider.id}`, body);
        toast(`Saved provider ${trimmedName}.`);
      } else {
        await send("POST", "/api/admin/providers", body);
        toast(`Created provider ${trimmedName}.`);
      }
      onSaved();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not save the provider.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={provider ? `Edit ${provider.name}` : "New provider"}
      onClose={() => {
        if (!saving) onClose();
      }}
      width="lg"
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="provider-name">name</Label>
            <Input
              id="provider-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="OpenAI"
              maxLength={MAX_NAME}
            />
          </div>
          <div>
            <Label htmlFor="provider-slug">slug</Label>
            <Input
              id="provider-slug"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              placeholder="openai"
              spellCheck={false}
              className="font-mono text-[12px]"
              maxLength={MAX_SLUG}
            />
            <p className="mt-1 text-[11px] text-dim">
              Blank derives from the name. Lowercase letters, digits and hyphens.
            </p>
          </div>
        </div>

        <div>
          <Label htmlFor="provider-base">base_url</Label>
          <Input
            id="provider-base"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://api.openai.com/v1"
            spellCheck={false}
            className="font-mono text-[12px]"
          />
        </div>

        <div>
          <Label htmlFor="provider-proxies">proxy_urls — one URL per line</Label>
          <Textarea
            id="provider-proxies"
            value={proxyUrls}
            onChange={(event) => setProxyUrls(event.target.value)}
            placeholder="http://user:pass@host:port"
            spellCheck={false}
            className="font-mono text-[12px]"
            rows={3}
          />
          <p className="mt-1 text-[11px] text-dim">
            One proxy URL per line. Calls rotate through them; leave empty for
            direct egress.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="provider-chat-path">chat_path</Label>
            <Input
              id="provider-chat-path"
              value={chatPath}
              onChange={(event) => setChatPath(event.target.value)}
              placeholder="/chat/completions"
              spellCheck={false}
              className="font-mono text-[12px]"
              maxLength={MAX_PATH}
            />
            <p className="mt-1 text-[11px] text-dim">
              Appended to the base URL. Use /messages for an Anthropic provider
              with a /v1 base URL; use /chat/completions for OpenAI-compatible providers.
            </p>
          </div>
          <div>
            <Label htmlFor="provider-auth">auth_style</Label>
            <Select
              id="provider-auth"
              value={authStyle}
              onChange={(event) => setAuthStyle(event.target.value as AuthStyle)}
            >
              <option value="bearer">bearer — Authorization: Bearer &lt;key&gt;</option>
              <option value="x-api-key">x-api-key — x-api-key: &lt;key&gt;</option>
            </Select>
          </div>
        </div>

        <div>
          <Label htmlFor="provider-notes">notes</Label>
          <Textarea
            id="provider-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Console URL, rate limits, account owner, rotation cadence..."
            rows={3}
            maxLength={MAX_NOTES}
          />
        </div>

        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
            className="size-4 rounded border-line bg-ink accent-mint"
          />
          Active — its keys serve traffic
        </label>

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
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" loading={saving}>
            {!saving && <Boxes size={14} />}
            {provider ? "Save provider" : "Create provider"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
