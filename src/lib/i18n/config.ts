/**
 * Locale catalogue. Vietnamese sits first because the storefront audience is
 * Vietnamese; the remaining ten are the most widely spoken languages after it.
 * `dir` drives the RTL flip in the root layout.
 */
export const LOCALES = [
  { code: "vi", label: "Vietnamese", native: "Tiếng Việt", dir: "ltr" },
  { code: "en", label: "English", native: "English", dir: "ltr" },
  { code: "zh", label: "Chinese (Simplified)", native: "简体中文", dir: "ltr" },
  { code: "es", label: "Spanish", native: "Español", dir: "ltr" },
  { code: "hi", label: "Hindi", native: "हिन्दी", dir: "ltr" },
  { code: "fr", label: "French", native: "Français", dir: "ltr" },
  { code: "ar", label: "Arabic", native: "العربية", dir: "rtl" },
  { code: "bn", label: "Bengali", native: "বাংলা", dir: "ltr" },
  { code: "pt", label: "Portuguese", native: "Português", dir: "ltr" },
  { code: "ru", label: "Russian", native: "Русский", dir: "ltr" },
  { code: "ja", label: "Japanese", native: "日本語", dir: "ltr" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "vx_locale";
export const LOCALE_MAX_AGE = 60 * 60 * 24 * 365;

const CODES = new Set<string>(LOCALES.map((entry) => entry.code));

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && CODES.has(value);
}

export function dirOf(locale: Locale): "ltr" | "rtl" {
  return LOCALES.find((entry) => entry.code === locale)?.dir ?? "ltr";
}

/**
 * No cookie yet: take the first supported language the browser advertises.
 * `vi-VN` and `vi` both resolve to `vi`; an unknown tag falls through to the
 * default so the first paint is still in a language the visitor can read.
 */
export function localeFromAcceptLanguage(header: string | null): Locale {
  if (!header) return DEFAULT_LOCALE;
  const ranked = header
    .split(",")
    .map((part) => {
      const [tag, quality] = part.trim().split(";q=");
      return { tag: tag.trim().toLowerCase(), quality: Number(quality ?? 1) };
    })
    .filter((entry) => entry.tag.length > 0)
    .sort((a, b) => b.quality - a.quality);
  for (const entry of ranked) {
    const base = entry.tag.split("-")[0];
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}
