"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RotateCcw, Save } from "lucide-react";
import {
  Button,
  Input,
  Label,
  Textarea,
} from "@/components/ui";
import { useToast } from "@/components/toast";
import type { ModelEntry, Settings } from "@/lib/types";

interface Fields {
  site_name: string;
  signup_bonus_credits: string;
  price_in: string;
  price_out: string;
  payment_qr_url: string;
  payment_instructions: string;
  admin_webhook_url: string;
  models: string;
}

function fieldsFrom(settings: Settings): Fields {
  return {
    site_name: settings.site_name,
    signup_bonus_credits: String(settings.signup_bonus_credits),
    price_in: String(settings.pricing.in_per_mtok),
    price_out: String(settings.pricing.out_per_mtok),
    payment_qr_url: settings.payment_qr_url,
    payment_instructions: settings.payment_instructions,
    admin_webhook_url: settings.admin_webhook_url,
    models: JSON.stringify(settings.models, null, 2),
  };
}

function isHttpUrlOrEmpty(value: string): boolean {
  if (value === "") return true;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates the JSON editor and returns a parsed catalog or an error message. */
function parseModels(raw: string): { models: ModelEntry[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { error: err instanceof Error ? `Invalid JSON: ${err.message}` : "Invalid JSON." };
  }
  if (!Array.isArray(parsed)) return { error: "Models must be a JSON array." };

  const models: ModelEntry[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < parsed.length; index += 1) {
    const item: unknown = parsed[index];
    const at = `Entry ${index + 1}`;
    if (!isRecord(item)) return { error: `${at} must be an object.` };

    if (!nonEmptyString(item.id)) return { error: `${at}: "id" is required.` };
    if (!nonEmptyString(item.alias)) return { error: `${at}: "alias" is required.` };
    if (!nonEmptyString(item.upstream_model)) {
      return { error: `${at}: "upstream_model" is required.` };
    }
    if (!nonEmptyString(item.name)) return { error: `${at}: "name" is required.` };

    const alias = item.alias.trim();
    if (seen.has(alias)) return { error: `${at}: duplicate alias "${alias}".` };
    seen.add(alias);

    const contextWindow = item.context_window;
    if (
      typeof contextWindow !== "number" ||
      !Number.isInteger(contextWindow) ||
      contextWindow < 0
    ) {
      return { error: `${at}: "context_window" must be an integer >= 0.` };
    }
    if (!finiteNumber(item.price_in_per_mtok) || item.price_in_per_mtok < 0) {
      return { error: `${at}: "price_in_per_mtok" must be a number >= 0.` };
    }
    if (!finiteNumber(item.price_out_per_mtok) || item.price_out_per_mtok < 0) {
      return { error: `${at}: "price_out_per_mtok" must be a number >= 0.` };
    }
    if (typeof item.active !== "boolean") {
      return { error: `${at}: "active" must be true or false.` };
    }

    models.push({
      id: item.id.trim(),
      alias,
      upstream_model: item.upstream_model.trim(),
      name: item.name.trim(),
      context_window: contextWindow,
      price_in_per_mtok: item.price_in_per_mtok,
      price_out_per_mtok: item.price_out_per_mtok,
      active: item.active,
    });
  }

  return { models };
}

async function readError(res: Response): Promise<string> {
  try {
    const raw: unknown = await res.json();
    if (raw && typeof raw === "object" && "error" in raw) {
      const value = (raw as { error?: unknown }).error;
      if (typeof value === "string" && value.length > 0) return value;
    }
  } catch {
    // fall through to the generic message
  }
  return `Request failed (${res.status}).`;
}

export function SettingsForm({ initial }: { initial: Settings }) {
  const router = useRouter();
  const toast = useToast();

  const [fields, setFields] = useState<Fields>(() => fieldsFrom(initial));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const modelsResult = useMemo(() => parseModels(fields.models), [fields.models]);
  const modelsError = "error" in modelsResult ? modelsResult.error : null;

  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => {
    setFields((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
  };

  const reset = () => {
    setFields(fieldsFrom(initial));
    setFormError(null);
    setSaved(false);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSaved(false);

    const siteName = fields.site_name.trim();
    if (siteName.length === 0 || siteName.length > 80) {
      setFormError("Site name must be between 1 and 80 characters.");
      return;
    }

    const bonus = Number(fields.signup_bonus_credits);
    if (!Number.isSafeInteger(bonus) || bonus < 0) {
      setFormError("Signup bonus must be a whole number of credits (0 or more).");
      return;
    }

    const priceIn = Number(fields.price_in);
    const priceOut = Number(fields.price_out);
    if (!Number.isFinite(priceIn) || priceIn < 0) {
      setFormError("Fallback input price must be a number of 0 or more.");
      return;
    }
    if (!Number.isFinite(priceOut) || priceOut < 0) {
      setFormError("Fallback output price must be a number of 0 or more.");
      return;
    }

    if (!isHttpUrlOrEmpty(fields.payment_qr_url.trim())) {
      setFormError("Payment QR URL must be an http(s) URL or blank.");
      return;
    }
    if (!isHttpUrlOrEmpty(fields.admin_webhook_url.trim())) {
      setFormError("Webhook URL must be an http(s) URL or blank.");
      return;
    }
    if (fields.payment_instructions.length > 4000) {
      setFormError("Payment instructions are limited to 4000 characters.");
      return;
    }

    const parsed = parseModels(fields.models);
    if ("error" in parsed) {
      setFormError(parsed.error);
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          site_name: siteName,
          signup_bonus_credits: bonus,
          pricing: { in_per_mtok: priceIn, out_per_mtok: priceOut },
          payment_qr_url: fields.payment_qr_url.trim(),
          payment_instructions: fields.payment_instructions.trim(),
          admin_webhook_url: fields.admin_webhook_url.trim(),
          models: parsed.models,
        }),
      });
      if (!res.ok) throw new Error(await readError(res));

      toast("Settings saved.");
      setSaved(true);
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not save settings.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-[13px] font-semibold tracking-tight">Identity</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="site-name">Site name</Label>
            <Input
              id="site-name"
              value={fields.site_name}
              onChange={(event) => set("site_name", event.target.value)}
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="signup-bonus">Signup bonus (credits)</Label>
            <Input
              id="signup-bonus"
              value={fields.signup_bonus_credits}
              onChange={(event) => set("signup_bonus_credits", event.target.value)}
              inputMode="numeric"
            />
            <p className="mt-1 text-[11px] text-dim">1,000,000 credits = $1.</p>
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <h2 className="text-[13px] font-semibold tracking-tight">
          Fallback pricing
        </h2>
        <p className="text-[12px] text-muted">
          Per-million-token prices used only when a model entry is missing its own
          price.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="price-in">Input per Mtok</Label>
            <Input
              id="price-in"
              value={fields.price_in}
              onChange={(event) => set("price_in", event.target.value)}
              inputMode="decimal"
            />
          </div>
          <div>
            <Label htmlFor="price-out">Output per Mtok</Label>
            <Input
              id="price-out"
              value={fields.price_out}
              onChange={(event) => set("price_out", event.target.value)}
              inputMode="decimal"
            />
          </div>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <h2 className="text-[13px] font-semibold tracking-tight">Payments</h2>
        <div>
          <Label htmlFor="qr-url">Payment QR image URL</Label>
          <Input
            id="qr-url"
            value={fields.payment_qr_url}
            onChange={(event) => set("payment_qr_url", event.target.value)}
            placeholder="https://…"
          />
        </div>
        <div>
          <Label htmlFor="instructions">Payment instructions</Label>
          <Textarea
            id="instructions"
            value={fields.payment_instructions}
            onChange={(event) => set("payment_instructions", event.target.value)}
            maxLength={4000}
          />
        </div>
        <div>
          <Label htmlFor="webhook">Admin webhook URL</Label>
          <Input
            id="webhook"
            value={fields.admin_webhook_url}
            onChange={(event) => set("admin_webhook_url", event.target.value)}
            placeholder="https://hooks.example.com/…"
          />
          <p className="mt-1 text-[11px] text-dim">
            Receives order and pool notifications. Leave blank to disable.
          </p>
        </div>
      </section>

      <section className="space-y-3 border-t border-line pt-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[13px] font-semibold tracking-tight">
              Model catalog
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              JSON array of{" "}
              <code className="font-mono text-dim">ModelEntry</code> objects. Aliases
              must be unique.
            </p>
            <p className="mt-1 text-[11.5px] text-dim">
              The <Link href="/admin/models" className="text-fg underline decoration-line underline-offset-2 hover:decoration-fg">Models page</Link>{" "}
              is the live routing table; this JSON is only the fallback used while
              that table is empty.
            </p>
          </div>
          <span
            className={
              modelsError
                ? "whitespace-nowrap rounded-md border border-bad/30 bg-bad/10 px-1.5 py-0.5 text-[11px] text-bad"
                : "whitespace-nowrap rounded-md border border-ok/30 bg-ok/10 px-1.5 py-0.5 text-[11px] text-ok"
            }
          >
            {modelsError ? "invalid" : "valid JSON"}
          </span>
        </div>

        <Textarea
          value={fields.models}
          onChange={(event) => set("models", event.target.value)}
          spellCheck={false}
          className="min-h-72"
          aria-label="Models JSON"
        />
        {modelsError && (
          <p className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 font-mono text-[11.5px] text-bad">
            {modelsError}
          </p>
        )}
      </section>

      {formError && (
        <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
          {formError}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
        <span className="text-[11.5px] text-dim">
          {saved ? "Saved. Refresh to confirm." : "Unsaved changes are local."}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={reset}
            disabled={saving}
          >
            <RotateCcw size={13} />
            Reset
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={saving}
            disabled={modelsError !== null}
          >
            {!saving && <Save size={13} />}
            Save settings
          </Button>
        </div>
      </div>
    </form>
  );
}
