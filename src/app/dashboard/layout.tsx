import type { Metadata } from "next";
import {
  BarChart3,
  BookOpen,
  CreditCard,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Wallet,
  ShoppingBag,
} from "lucide-react";
import { requireUser } from "@/lib/auth";
import { getI18n } from "@/lib/i18n/server";
import { AppShell, type ShellItem } from "@/components/app-shell";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.dashboard"), description: t("shell.dashboardDesc") };
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { profile } = await requireUser();
  const { t } = await getI18n();

  const items: ShellItem[] = [
    { href: "/dashboard", label: t("shell.overview"), icon: <LayoutDashboard size={16} /> },
    { href: "/dashboard/keys", label: t("shell.keys"), icon: <KeyRound size={16} /> },
    { href: "/dashboard/usage", label: t("shell.usage"), icon: <BarChart3 size={16} /> },
    { href: "/dashboard/quickstart", label: t("shell.quickstart"), icon: <BookOpen size={16} /> },
    { href: "/dashboard/playground", label: t("shell.playground"), icon: <FlaskConical size={16} /> },
    { href: "/dashboard/billing", label: t("shell.billing"), icon: <CreditCard size={16} /> },
    { href: "/dashboard/wallet", label: t("shell.wallet"), icon: <Wallet size={16} /> },
    { href: "/shop", label: t("shell.shop"), icon: <ShoppingBag size={16} /> },
  ];

  return (
    <AppShell
      items={items}
      title={t("shell.dashboard")}
      badge={profile.role === "admin" ? "admin" : "app"}
    >
      {children}
    </AppShell>
  );
}
