"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Globe } from "lucide-react";
import {
  LOCALES,
  LOCALE_COOKIE,
  LOCALE_MAX_AGE,
  isLocale,
  type Locale,
} from "@/lib/i18n/config";
import { cn } from "@/components/ui";

/**
 * Writes the preference to a cookie and refreshes the server tree so every
 * server component re-renders in the new language. The cookie is written both
 * to document.cookie (instant, works before React commits) and the DOM lang/dir
 * attributes are flipped immediately so Arabic does not wait for the round trip.
 */
export function LanguageSelect({
  locale,
  label,
  className,
}: {
  locale: Locale;
  label: string;
  className?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function change(next: string) {
    if (!isLocale(next) || next === locale) return;
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${LOCALE_MAX_AGE}; samesite=lax`;
    const dir = LOCALES.find((entry) => entry.code === next)?.dir ?? "ltr";
    document.documentElement.lang = next;
    document.documentElement.dir = dir;
    startTransition(() => router.refresh());
  }

  return (
    <label
      className={cn(
        "relative inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-2 px-2 py-1 text-[12px] text-muted",
        pending && "opacity-60",
        className,
      )}
      aria-busy={pending}
    >
      <Globe size={13} className="text-dim" aria-hidden />
      <span className="sr-only">{label}</span>
      <select
        value={locale}
        onChange={(event) => change(event.target.value)}
        aria-label={label}
        className="cursor-pointer appearance-none bg-transparent pr-3 text-[12px] text-fg outline-none"
      >
        {LOCALES.map((entry) => (
          <option key={entry.code} value={entry.code} lang={entry.code}>
            {entry.native}
          </option>
        ))}
      </select>
      <span
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-dim"
        aria-hidden
      >
        ▾
      </span>
    </label>
  );
}
