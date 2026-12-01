"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Locale } from "@/lib/i18n/config";
import type { MessageKey } from "@/lib/i18n/messages/en";

export type Vars = Record<string, string | number>;

interface Ctx {
  locale: Locale;
  dir: "ltr" | "rtl";
  t: (key: MessageKey, vars?: Vars) => string;
}

export type T = Ctx["t"];

const I18nContext = createContext<Ctx | null>(null);

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : match,
  );
}

/**
 * Seeded on the server with the already-resolved locale and its merged message
 * table, so the first paint matches the HTML the server rendered — no flash of
 * English while a dictionary loads in the browser.
 */
export function I18nProvider({
  locale,
  dir,
  messages,
  children,
}: {
  locale: Locale;
  dir: "ltr" | "rtl";
  messages: Record<MessageKey, string>;
  children: ReactNode;
}) {
  const value = useMemo<Ctx>(
    () => ({
      locale,
      dir,
      t: (key, vars) => interpolate(messages[key] ?? key, vars),
    }),
    [locale, dir, messages],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): Ctx {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}

export function useT() {
  return useI18n().t;
}
