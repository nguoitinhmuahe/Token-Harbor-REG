import { cache } from "react";
import { redirect } from "next/navigation";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import type { Profile } from "@/lib/types";

export interface SessionProfile {
  userId: string;
  email: string;
  profile: Profile;
}

// Deduplicate layout/page checks within one render, never across users or requests.
export const getSessionProfile = cache(async (): Promise<SessionProfile | null> => {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, email, role, balance_credits, wallet_vnd, is_banned, created_at")
    .eq("id", user.id)
    .maybeSingle<Profile>();

  if (!profile) return null;
  return { userId: user.id, email: profile.email || user.email || "", profile };
});

export async function requireUser(): Promise<SessionProfile> {
  const session = await getSessionProfile();
  if (!session) redirect("/login");
  if (session.profile.is_banned) redirect("/banned");
  return session;
}

export async function requireAdmin(): Promise<SessionProfile> {
  const session = await requireUser();
  if (session.profile.role !== "admin") redirect("/dashboard");
  return session;
}

export async function isAdmin(userId: string): Promise<boolean> {
  const { data } = await createServiceClient()
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle<{ role: string }>();
  return data?.role === "admin";
}
