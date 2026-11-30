import type { Metadata } from "next";
import {
  Boxes,
  Coins,
  LayoutDashboard,
  Package,
  Route,
  Server,
  Settings,
  ShoppingCart,
  Ticket,
  Users,
} from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { AppShell, type ShellItem } from "@/components/app-shell";

export const metadata: Metadata = {
  title: "Admin",
  description:
    "Operator console for upstream pool health, orders, codes, users and settings.",
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdmin();

  const items: ShellItem[] = [
    { href: "/admin", label: "Overview", icon: <LayoutDashboard size={16} /> },
    { href: "/admin/providers", label: "Providers", icon: <Boxes size={16} /> },
    { href: "/admin/upstream", label: "Keys", icon: <Server size={16} /> },
    { href: "/admin/models", label: "Models", icon: <Route size={16} /> },
    { href: "/admin/products", label: "Products", icon: <Package size={16} /> },
    { href: "/admin/orders", label: "Orders", icon: <ShoppingCart size={16} /> },
    { href: "/admin/codes", label: "Codes", icon: <Ticket size={16} /> },
    { href: "/admin/users", label: "Users", icon: <Users size={16} /> },
    { href: "/admin/wallet", label: "Wallets", icon: <Coins size={16} /> },
    { href: "/admin/settings", label: "Settings", icon: <Settings size={16} /> },
  ];

  return (
    <AppShell items={items} title="Admin console" badge="admin">
      {children}
    </AppShell>
  );
}
