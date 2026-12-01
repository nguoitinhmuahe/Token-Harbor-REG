"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { LogOut } from "lucide-react";
import { cn } from "@/components/ui";
import { createBrowserClient } from "@/lib/supabase/client";
import { LanguageSelect } from "@/components/language-select";
import { useI18n } from "@/components/i18n-provider";

export interface ShellItem {
  href: string;
  label: string;
  icon: React.ReactNode;
}

export function AppShell({
  items,
  title,
  badge,
  children,
}: {
  items: ShellItem[];
  title: string;
  badge?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { locale, t } = useI18n();

  const signOut = async () => {
    await createBrowserClient().auth.signOut();
    window.location.href = "/";
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-6xl gap-6 px-4 py-5">
      <aside className="hidden w-52 shrink-0 flex-col md:flex">
        <Link href="/" className="mb-6 flex items-center gap-2 text-[13px] font-semibold tracking-tight">
          <Image className="brand-logo" src="/brand/logo.jpg" alt="" width={30} height={30} />
          VxezeRouter
          <span className="ml-1.5 rounded bg-panel-2 px-1.5 py-0.5 text-[10px] font-medium text-muted">
            {badge ?? "app"}
          </span>
        </Link>
        <nav className="flex flex-col gap-0.5">
          {items.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2.5 py-2 text-[12.5px]",
                  active
                    ? "bg-panel-2 text-fg"
                    : "text-muted hover:bg-panel hover:text-fg",
                )}
              >
                <span className="text-dim">{item.icon}</span>
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto flex flex-col gap-2">
          <LanguageSelect locale={locale} label={t("common.language")} />
          <button
            onClick={signOut}
            className="flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] text-muted hover:bg-panel hover:text-fg"
          >
            <LogOut size={15} className="text-dim" />
            {t("nav.signout")}
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1">
        <div className="mb-5 flex items-center justify-between gap-2 md:hidden">
          <Link href="/" className="text-[13px] font-semibold">
            VxezeRouter
          </Link>
          <div className="flex items-center gap-2">
            <LanguageSelect locale={locale} label={t("common.language")} />
            <button onClick={signOut} className="text-[12px] text-muted">
              {t("nav.signout")}
            </button>
          </div>
        </div>
        <div className="mb-5 flex gap-1 overflow-x-auto md:hidden">
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "whitespace-nowrap rounded-md border px-2.5 py-1.5 text-[12px]",
                pathname === item.href
                  ? "border-line-2 bg-panel-2 text-fg"
                  : "border-line text-muted",
              )}
            >
              {item.label}
            </Link>
          ))}
        </div>
        <h1 className="mb-4 text-lg font-semibold tracking-tight">{title}</h1>
        {children}
      </main>
    </div>
  );
}
