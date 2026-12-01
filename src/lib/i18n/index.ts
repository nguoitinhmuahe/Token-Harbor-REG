import { DEFAULT_LOCALE, type Locale } from "./config";
import { en, type MessageKey } from "./messages/en";
import { vi } from "./messages/vi";
import { zh } from "./messages/zh";
import { es } from "./messages/es";
import { hi } from "./messages/hi";
import { fr } from "./messages/fr";
import { ar } from "./messages/ar";
import { bn } from "./messages/bn";
import { pt } from "./messages/pt";
import { ru } from "./messages/ru";
import { ja } from "./messages/ja";

export type { MessageKey };
export type Vars = Record<string, string | number>;

/**
 * Locale → overrides. English is the source of truth and is complete; every
 * other table may be partial and simply falls through per key.
 */
const TABLES: Record<Locale, Partial<Record<MessageKey, string>>> = {
  en,
  vi,
  zh,
  es,
  hi,
  fr,
  ar,
  bn,
  pt,
  ru,
  ja,
};

export type T = (key: MessageKey, vars?: Vars) => string;

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : match,
  );
}

export function tFor(locale: Locale): T {
  const table = TABLES[locale] ?? en;
  return (key, vars) => interpolate(table[key] ?? en[key] ?? key, vars);
}

/** Serialisable slice for the client provider — one locale, English backfill. */
export function messagesFor(locale: Locale): Record<MessageKey, string> {
  const merged = { ...en } as Record<MessageKey, string>;
  for (const [key, value] of Object.entries(TABLES[locale] ?? {})) {
    if (typeof value === "string") merged[key as MessageKey] = value;
  }
  return merged;
}

export { DEFAULT_LOCALE };
