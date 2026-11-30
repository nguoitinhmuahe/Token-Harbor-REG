function need(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

// A dynamic read wins on the server (so a runtime value overrides whatever was
// present at build time), and the literal `process.env.X` argument is what the
// Next compiler inlines into client bundles, where the dynamic read is
// undefined.
function pick(name: string, literal: string | undefined): string {
  const runtime =
    typeof process !== "undefined" ? process.env[name] : undefined;
  return need(name, runtime ?? literal);
}

export const env = {
  get supabaseUrl(): string {
    return pick("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL);
  },
  get supabaseAnonKey(): string {
    return pick(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    );
  },
  get serviceRoleKey(): string {
    return pick(
      "SUPABASE_SERVICE_ROLE_KEY",
      process.env.SUPABASE_SERVICE_ROLE_KEY,
    );
  },
  get cronSecret(): string {
    return process.env.CRON_SECRET ?? "";
  },
  get publicSiteUrl(): string {
    return (
      process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ??
      "http://localhost:3000"
    );
  },
  get adminWebhookUrl(): string {
    return process.env.ADMIN_WEBHOOK_URL ?? "";
  },
};
