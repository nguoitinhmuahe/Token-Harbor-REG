"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Route, Trash2 } from "lucide-react";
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
  Th,
} from "@/components/ui";
import { useToast } from "@/components/toast";

export interface ModelRow {
  id: string;
  alias: string;
  name: string;
  provider_id: string | null;
  provider_name: string | null;
  upstream_key_id: string | null;
  key_label: string | null;
  upstream_model: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
  is_active: boolean;
  sort: number;
}

export interface ProviderOption {
  id: string;
  name: string;
}

export interface KeyOption {
  id: string;
  label: string;
  provider_id: string | null;
}

type Payload = Record<string, unknown>;
type Target = ModelRow | "new";

const ALIAS_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const MAX_CONTEXT = 2_000_000;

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

function money(value: number): string {
  return value.toLocaleString("en-US");
}

function ActiveDot({ active }: { active: boolean }) {
  return (
    <Badge tone={active ? "ok" : "neutral"}>{active ? "active" : "off"}</Badge>
  );
}

export function ModelTable({
  models,
  providers,
  keys,
  total,
}: {
  models: ModelRow[];
  providers: ProviderOption[];
  keys: KeyOption[];
  total: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [target, setTarget] = useState<Target | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ModelRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await send("DELETE", `/api/admin/models/${deleteTarget.id}`);
      toast(`Deleted model ${deleteTarget.alias}.`);
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete the model.",
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">Catalog</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {total === 0
              ? "No models yet."
              : `${total.toLocaleString("en-US")} model${total === 1 ? "" : "s"} · public aliases route through the gateway`}
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
          <Plus size={14} />
          New model
        </Button>
      </div>

      {models.length === 0 ? (
        <Empty
          title="No models on this page"
          hint="Add a model alias and point it at a provider or a pinned key."
          action={
            <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
              <Plus size={14} />
              New model
            </Button>
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Alias</Th>
              <Th>Name</Th>
              <Th>Routing</Th>
              <Th>Upstream</Th>
              <Th className="text-right">Price in / out</Th>
              <Th className="text-right">Context</Th>
              <Th>Active</Th>
              <Th className="text-right">Sort</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <tr key={model.id} className="hover:bg-panel-2/40">
                <Td>
                  <code className="font-mono text-[11.5px] text-fg">
                    {model.alias}
                  </code>
                </Td>
                <Td className="max-w-40 truncate">{model.name}</Td>
                <Td>
                  <div className="max-w-48 truncate text-[11.5px]">
                    {model.provider_name ? (
                      <span className="text-fg">{model.provider_name}</span>
                    ) : (
                      <span className="text-dim">any healthy key</span>
                    )}
                  </div>
                  {model.key_label && (
                    <div className="max-w-48 truncate text-[10.5px] text-violet">
                      pinned ····{model.key_label}
                    </div>
                  )}
                </Td>
                <Td>
                  <code className="font-mono text-[11px] text-muted">
                    {model.upstream_model}
                  </code>
                </Td>
                <Td className="num whitespace-nowrap text-right text-[11.5px] text-muted">
                  {money(model.price_in_per_mtok)} / {money(model.price_out_per_mtok)}
                </Td>
                <Td className="num text-right text-[11.5px] text-muted">
                  {model.context_window.toLocaleString("en-US")}
                </Td>
                <Td>
                  <ActiveDot active={model.is_active} />
                </Td>
                <Td className="num text-right text-[11.5px] text-dim">
                  {model.sort}
                </Td>
                <Td className="text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit ${model.alias}`}
                      onClick={() => setTarget(model)}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete ${model.alias}`}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(model);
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
        <ModelEditor
          key={target === "new" ? "new" : target.id}
          model={target === "new" ? null : target}
          providers={providers}
          keys={keys}
          onClose={() => setTarget(null)}
          onSaved={() => {
            setTarget(null);
            router.refresh();
          }}
        />
      )}

      <Modal
        open={deleteTarget !== null}
        title="Delete model"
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
              Delete alias{" "}
              <code className="font-mono text-[11.5px] text-fg">
                {deleteTarget.alias}
              </code>
              ? Requests to it stop resolving after the next refresh.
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
                Delete model
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}

function ModelEditor({
  model,
  providers,
  keys,
  onClose,
  onSaved,
}: {
  model: ModelRow | null;
  providers: ProviderOption[];
  keys: KeyOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [alias, setAlias] = useState(model?.alias ?? "");
  const [name, setName] = useState(model?.name ?? "");
  const [providerId, setProviderId] = useState(model?.provider_id ?? "");
  const [keyId, setKeyId] = useState(model?.upstream_key_id ?? "");
  const [upstreamModel, setUpstreamModel] = useState(model?.upstream_model ?? "");
  const [contextWindow, setContextWindow] = useState(
    String(model?.context_window ?? 8192),
  );
  const [priceIn, setPriceIn] = useState(String(model?.price_in_per_mtok ?? 100));
  const [priceOut, setPriceOut] = useState(
    String(model?.price_out_per_mtok ?? 300),
  );
  const [sort, setSort] = useState(String(model?.sort ?? 100));
  const [active, setActive] = useState(model?.is_active ?? true);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const providerKeys = useMemo(() => {
    if (!providerId) return keys;
    return keys.filter((key) => key.provider_id === providerId);
  }, [keys, providerId]);

  const onProviderChange = (next: string) => {
    setProviderId(next);
    if (next && keyId) {
      const key = keys.find((item) => item.id === keyId);
      if (!key || key.provider_id !== next) setKeyId("");
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const trimmedAlias = alias.trim().toLowerCase();
    if (!ALIAS_RE.test(trimmedAlias)) {
      setFormError(
        "Alias must be 1-64 chars, start alphanumeric, and use only a-z 0-9 . _ : -.",
      );
      return;
    }

    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 120) {
      setFormError("Name is required (1-120 characters).");
      return;
    }

    const trimmedUpstream = upstreamModel.trim();
    if (!trimmedUpstream || trimmedUpstream.length > 200) {
      setFormError("Upstream model is required (1-200 characters).");
      return;
    }

    const context = Number(contextWindow);
    if (!Number.isInteger(context) || context < 1 || context > MAX_CONTEXT) {
      setFormError(`Context window must be a whole number from 1 to ${MAX_CONTEXT}.`);
      return;
    }

    const input = Number(priceIn);
    const output = Number(priceOut);
    if (!Number.isInteger(input) || input < 0) {
      setFormError("Input price must be a whole number of credits (0 or more).");
      return;
    }
    if (!Number.isInteger(output) || output < 0) {
      setFormError("Output price must be a whole number of credits (0 or more).");
      return;
    }

    const sortValue = Number(sort);
    if (!Number.isInteger(sortValue) || sortValue < 0 || sortValue > 1_000_000) {
      setFormError("Sort must be a whole number from 0 to 1,000,000.");
      return;
    }

    if (keyId && providerId) {
      const key = keys.find((item) => item.id === keyId);
      if (!key || key.provider_id !== providerId) {
        setFormError("The pinned key does not belong to the chosen provider.");
        return;
      }
    }

    const body = {
      alias: trimmedAlias,
      name: trimmedName,
      provider_id: providerId || null,
      upstream_key_id: keyId || null,
      upstream_model: trimmedUpstream,
      context_window: context,
      price_in_per_mtok: input,
      price_out_per_mtok: output,
      sort: sortValue,
      is_active: active,
    };

    setSaving(true);
    try {
      if (model) {
        await send("PATCH", `/api/admin/models/${model.id}`, body);
        toast(`Saved model ${trimmedAlias}.`);
      } else {
        await send("POST", "/api/admin/models", body);
        toast(`Created model ${trimmedAlias}.`);
      }
      onSaved();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not save the model.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={model ? `Edit ${model.alias}` : "New model"}
      onClose={() => {
        if (!saving) onClose();
      }}
      width="lg"
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="model-alias">Public model ID (alias)</Label>
            <Input
              id="model-alias"
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder="gpt-4o-mini"
              spellCheck={false}
              className="font-mono text-[12px]"
              maxLength={64}
            />
            <p className="mt-1 text-[11px] text-dim">
              Customers send this as model, e.g. deepseek-v4.1-flash-free. Stored lowercase.
            </p>
          </div>
          <div>
            <Label htmlFor="model-name">name</Label>
            <Input
              id="model-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="GPT-4o mini"
              maxLength={120}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="model-provider">provider</Label>
            <Select
              id="model-provider"
              value={providerId}
              onChange={(event) => onProviderChange(event.target.value)}
            >
              <option value="">Any healthy key</option>
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="model-key">pinned key</Label>
            <Select
              id="model-key"
              value={keyId}
              onChange={(event) => setKeyId(event.target.value)}
            >
              <option value="">Whole pool</option>
              {providerKeys.map((key) => (
                <option key={key.id} value={key.id}>
                  ····{key.label}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-[11px] text-dim">
              Empty uses the provider pool. A pinned key wins over it.
            </p>
          </div>
        </div>

        <div>
          <Label htmlFor="model-upstream">upstream model</Label>
          <Input
            id="model-upstream"
            value={upstreamModel}
            onChange={(event) => setUpstreamModel(event.target.value)}
            placeholder="gpt-4o-mini-2024-07-18"
            spellCheck={false}
            className="font-mono text-[12px]"
            maxLength={200}
          />
          <p className="mt-1 text-[11px] text-dim">
            Exact model ID sent to the provider, e.g. deepseek-v4.1-flash:free. It can differ from the public alias.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <Label htmlFor="model-context">context window</Label>
            <Input
              id="model-context"
              value={contextWindow}
              onChange={(event) => setContextWindow(event.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="model-price-in">price in / Mtok</Label>
            <Input
              id="model-price-in"
              value={priceIn}
              onChange={(event) => setPriceIn(event.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="model-price-out">price out / Mtok</Label>
            <Input
              id="model-price-out"
              value={priceOut}
              onChange={(event) => setPriceOut(event.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="model-sort">sort</Label>
            <Input
              id="model-sort"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              inputMode="numeric"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
            className="size-4 rounded border-line bg-ink accent-mint"
          />
          Active — served by the gateway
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
            {!saving && <Route size={14} />}
            {model ? "Save model" : "Create model"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
