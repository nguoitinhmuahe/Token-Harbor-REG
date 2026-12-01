"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { createBrowserClient } from "@/lib/supabase/client";
import { LanguageSelect } from "@/components/language-select";
import { useI18n } from "@/components/i18n-provider";

/**
 * Auth-aware nav that resolves the session in the browser. Keeping the page
 * itself free of `getSessionProfile()` is what lets the public pages stay
 * statically rendered behind `revalidate`.
 */
export function SiteNav() {
  const [signedIn, setSignedIn] = useState(false);
  const { locale, t } = useI18n();

  useEffect(() => {
    const supabase = createBrowserClient();
    let alive = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (alive) setSignedIn(Boolean(data.session?.user));
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSignedIn(Boolean(session?.user));
    });

    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, []);

  return (
    <header className="site-header sticky top-0 z-40 border-b border-line/70 bg-ink/85 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <Image className="brand-logo" src="/brand/logo.jpg" alt="" width={34} height={34} />
          <span className="brand-name">VxezeRouter</span>
        </Link>
        <nav className="flex items-center gap-1 text-[12.5px] text-muted">
          <LanguageSelect
            locale={locale}
            label={t("common.language")}
            className="mr-1 hidden sm:inline-flex"
          />
          <Link href="/status" className="rounded-md px-2.5 py-1.5 hover:bg-panel-2 hover:text-fg">
            {t("nav.status")}
          </Link>
          <Link href="/shop" className="rounded-md px-2.5 py-1.5 hover:bg-panel-2 hover:text-fg">
            {t("nav.credits")}
          </Link>
          {signedIn ? (
            <Link
              href="/dashboard"
              className="ml-1 rounded-md bg-panel-2 px-3 py-1.5 text-fg hover:bg-line"
            >
              {t("nav.dashboard")}
            </Link>
          ) : (
            <>
              <Link href="/login" className="rounded-md px-2.5 py-1.5 hover:bg-panel-2 hover:text-fg">
                {t("nav.signin")}
              </Link>
              <Link
                href="/signup"
                className="ml-1 rounded-md bg-mint px-3 py-1.5 font-medium text-mint-ink hover:bg-mint/90"
              >
                {t("nav.getKeys")}
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
