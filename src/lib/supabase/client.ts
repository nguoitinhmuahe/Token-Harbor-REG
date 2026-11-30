import { createBrowserClient as create } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

export function createBrowserClient(): SupabaseClient {
  return create(env.supabaseUrl, env.supabaseAnonKey);
}
