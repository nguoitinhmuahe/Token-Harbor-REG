import { cache } from "react";
import { createServiceClient } from "@/lib/supabase/server";
import { getSettings } from "@/lib/settings";
import type { ModelEntry } from "@/lib/types";

export interface PublicModel {
  id: string;
  name: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
}

interface ModelRow {
  id: string;
  alias: string;
  name: string;
  upstream_model: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
  is_active: boolean;
  provider_id: string | null;
  upstream_key_id: string | null;
}

const COLUMNS =
  "id, alias, name, upstream_model, context_window, price_in_per_mtok, price_out_per_mtok, is_active, provider_id, upstream_key_id";

// Legacy settings are used only before the models table exists. Fallback rows
// carry no provider: they route to any healthy key, as before.
async function settingsModels(): Promise<ModelEntry[]> {
  const settings = await getSettings();
  return settings.models.map((m) => ({
    ...m,
    provider_id: null,
    upstream_key_id: null,
  }));
}

// One read per request even when a page asks for the list and then resolves an
// alias out of it.
export const loadModels = cache(async (): Promise<ModelEntry[]> => {
  const db = createServiceClient();
  const { data, error } = await db
    .from("models")
    .select(COLUMNS)
    .order("sort", { ascending: true })
    .order("alias", { ascending: true })
    .returns<ModelRow[]>();

  if (error?.code === "42P01" || error?.code === "PGRST205") return settingsModels();
  if (error) throw new Error(`Could not load models: ${error.message}`);
  if (!data) throw new Error("Could not load models: missing query result.");

  return data.map((row) => ({
    id: row.id,
    alias: row.alias,
    upstream_model: row.upstream_model,
    name: row.name,
    context_window: row.context_window,
    price_in_per_mtok: row.price_in_per_mtok,
    price_out_per_mtok: row.price_out_per_mtok,
    active: row.is_active,
    provider_id: row.provider_id,
    upstream_key_id: row.upstream_key_id,
  }));
});

export async function publicModels(): Promise<PublicModel[]> {
  const models = await loadModels();
  return models
    .filter((m) => m.active)
    .map((m) => ({
      id: m.alias,
      name: m.name,
      context_window: m.context_window,
      price_in_per_mtok: m.price_in_per_mtok,
      price_out_per_mtok: m.price_out_per_mtok,
    }));
}

export async function resolveModel(alias: string): Promise<ModelEntry | null> {
  const models = (await loadModels()).filter((m) => m.active);
  const wanted = alias.toLowerCase();
  return (
    models.find((m) => m.alias.toLowerCase() === wanted) ??
    models.find((m) => m.id.toLowerCase() === wanted) ??
    models.find((m) => m.upstream_model.toLowerCase() === wanted) ??
    null
  );
}

export function priceFor(
  model: ModelEntry,
  promptTokens: number,
  completionTokens: number,
): number {
  const raw =
    (model.price_in_per_mtok * promptTokens +
      model.price_out_per_mtok * completionTokens) /
    1_000_000;
  return Math.max(1, Math.ceil(raw));
}

export function usdFromCredits(credits: number): string {
  return `$${(credits / 1_000_000).toFixed(2)}`;
}
