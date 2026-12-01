export type Role = "user" | "admin";
export type Endpoint = "openai" | "anthropic";
export type UpstreamStatus = "healthy" | "cooldown" | "exhausted" | "invalid";
export type OrderStatus = "pending" | "approved" | "rejected";

export interface Profile {
  id: string;
  email: string;
  role: Role;
  balance_credits: number;
  wallet_vnd: number;
  is_banned: boolean;
  created_at: string;
}

export interface ApiKey {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  key_display: string;
  quota_limit: number | null;
  credits_used: number;
  rpm_limit: number;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export interface UpstreamKey {
  id: string;
  label: string;
  base_url: string;
  api_key: string;
  quota_check_url: string | null;
  is_active: boolean;
  status: UpstreamStatus;
  req_used: number;
  error_count: number;
  cooldown_until: string | null;
  last_checked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface RedemptionCode {
  id: string;
  code: string;
  kind: "credits" | "wallet";
  credits: number;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  created_at: string;
}

export interface Order {
  id: string;
  user_id: string;
  package_name: string;
  amount_display: string;
  credits: number;
  payment_method: string;
  transaction_ref: string | null;
  status: OrderStatus;
  created_at: string;
  updated_at: string;
}

export interface UsageLog {
  id: number;
  user_id: string;
  api_key_id: string | null;
  upstream_key_id: string | null;
  endpoint: Endpoint;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  credits_charged: number;
  status_code: number;
  latency_ms: number;
  created_at: string;
}

export interface ModelEntry {
  id: string;
  alias: string;
  upstream_model: string;
  name: string;
  context_window: number;
  price_in_per_mtok: number;
  price_out_per_mtok: number;
  active: boolean;
  /** Provider the model routes to; null means any healthy key. */
  provider_id?: string | null;
  /** Single pinned key; takes precedence over the provider pool. */
  upstream_key_id?: string | null;
}

export type AuthStyle = "bearer" | "x-api-key";

export interface Provider {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  auth_style: AuthStyle;
  chat_path: string;
  notes: string | null;
  proxy_urls: string[] | null;
  is_active: boolean;
  created_at: string;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  category: string;
  credits: number;
  price_vnd: number;
  list_price_vnd: number | null;
  badge: string | null;
  blurb: string;
  features: string[];
  is_active: boolean;
  sort: number;
  created_at: string;
}

export interface Pricing {
  in_per_mtok: number;
  out_per_mtok: number;
}

export interface Settings {
  site_name: string;
  signup_bonus_credits: number;
  pricing: Pricing;
  payment_qr_url: string;
  payment_instructions: string;
  admin_webhook_url: string;
  models: ModelEntry[];
}

export const PAGE_SIZE = 20;

export const DEFAULT_SETTINGS: Settings = {
  site_name: "VxezeRouter",
  signup_bonus_credits: 2000,
  pricing: { in_per_mtok: 300, out_per_mtok: 900 },
  payment_qr_url: "",
  payment_instructions:
    "Transfer the amount, then submit the transaction reference below.",
  admin_webhook_url: "",
  models: [],
};
