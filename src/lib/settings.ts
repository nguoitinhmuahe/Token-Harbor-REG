import { createServiceClient } from "@/lib/supabase/server";
import type { ModelEntry, Settings } from "@/lib/types";
import { DEFAULT_SETTINGS } from "@/lib/types";

type RawValue = unknown;

function asString(raw: RawValue, fallback: string): string {
  if (typeof raw === "string") return raw;
  return fallback;
}

function asNumber(raw: RawValue, fallback: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function asModels(raw: RawValue): ModelEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
    .map((m, i) => {
      const id = asString(m.id, `model-${i}`);
      return {
        id,
        alias: asString(m.alias, id),
        upstream_model: asString(m.upstream_model, id),
        name: asString(m.name, id),
        context_window: asNumber(m.context_window, 0),
        price_in_per_mtok: asNumber(
          m.price_in_per_mtok,
          DEFAULT_SETTINGS.pricing.in_per_mtok,
        ),
        price_out_per_mtok: asNumber(
          m.price_out_per_mtok,
          DEFAULT_SETTINGS.pricing.out_per_mtok,
        ),
        active: m.active !== false,
      };
    });
}

export async function getSettings(): Promise<Settings> {
  const db = createServiceClient();
  const { data, error } = await db.from("settings").select("key, value");
  if (error) return { ...DEFAULT_SETTINGS, models: [] };

  const map = new Map<string, RawValue>();
  for (const row of data ?? []) map.set(row.key, row.value);
  const pricing = (map.get("pricing") ?? {}) as Record<string, unknown>;

  return {
    site_name: asString(map.get("site_name"), DEFAULT_SETTINGS.site_name),
    signup_bonus_credits: asNumber(
      map.get("signup_bonus_credits"),
      DEFAULT_SETTINGS.signup_bonus_credits,
    ),
    pricing: {
      in_per_mtok: asNumber(
        pricing.in_per_mtok,
        DEFAULT_SETTINGS.pricing.in_per_mtok,
      ),
      out_per_mtok: asNumber(
        pricing.out_per_mtok,
        DEFAULT_SETTINGS.pricing.out_per_mtok,
      ),
    },
    payment_qr_url: asString(map.get("payment_qr_url"), ""),
    payment_instructions: asString(
      map.get("payment_instructions"),
      DEFAULT_SETTINGS.payment_instructions,
    ),
    admin_webhook_url: asString(map.get("admin_webhook_url"), ""),
    models: asModels(map.get("models")),
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const db = createServiceClient();
  const rows = Object.entries(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value }));
  if (rows.length === 0) return;
  const { error } = await db
    .from("settings")
    .upsert(rows, { onConflict: "key" });
  if (error) throw new Error(error.message);
}
