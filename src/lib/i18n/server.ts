import { cookies, headers } from "next/headers";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  isLocale,
  type Locale,
} from "./config";
import { localeFromAcceptLanguage } from "./config";
import { messagesFor, tFor, type MessageKey, type T } from "./index";

/**
 * Reads the visitor's locale: explicit cookie first, then the browser's
 * Accept-Language list, then English. Using `headers()` means callers become
 * dynamic — pages that were statically revalidated now render per request,
 * which is the price of server-rendered translations.
 */
export async function getLocale(): Promise<Locale> {
  const jar = await cookies();
  const saved = jar.get(LOCALE_COOKIE)?.value;
  if (isLocale(saved)) return saved;
  const store = await headers();
  return localeFromAcceptLanguage(store.get("accept-language"));
}

export interface I18n {
  locale: Locale;
  dir: "ltr" | "rtl";
  t: T;
  messages: Record<MessageKey, string>;
}

export async function getI18n(): Promise<I18n> {
  const locale = await getLocale();
  const messages = messagesFor(locale);
  return {
    locale,
    dir: locale === "ar" ? "rtl" : "ltr",
    t: tFor(locale),
    messages,
  };
}

export { DEFAULT_LOCALE };
