-- Per-provider egress proxies. Each upstream call through this provider may use
-- one of these URLs (http(s)://user:pass@host:port); empty means direct egress.
alter table public.providers
  add column if not exists proxy_urls text[] not null default '{}';
