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
import { AppShell, type ShellItem } from "@/components/app-shell";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Manage API keys, usage, credits and playground sessions.",
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { profile } = await requireUser();

  const items: ShellItem[] = [
    { href: "/dashboard", label: "Overview", icon: <LayoutDashboard size={16} /> },
    { href: "/dashboard/keys", label: "API Keys", icon: <KeyRound size={16} /> },
    { href: "/dashboard/usage", label: "Usage", icon: <BarChart3 size={16} /> },
    { href: "/dashboard/quickstart", label: "Quick Start", icon: <BookOpen size={16} /> },
    { href: "/dashboard/playground", label: "Playground", icon: <FlaskConical size={16} /> },
    { href: "/dashboard/billing", label: "Billing", icon: <CreditCard size={16} /> },
    { href: "/dashboard/wallet", label: "Wallet", icon: <Wallet size={16} /> },
    { href: "/shop", label: "Shop", icon: <ShoppingBag size={16} /> },
  ];

  return (
    <AppShell
      items={items}
      title="Dashboard"
      badge={profile.role === "admin" ? "admin" : "app"}
    >
      {children}
    </AppShell>
  );
}
