-- VxezeRouter schema: profiles, api keys, upstream pool, billing, logs, settings.
-- Run once in the Supabase SQL editor (see README).

-- gen_random_uuid() is core on PG13+; pgcrypto is only needed on older builds.
do $$
begin
  create extension if not exists pgcrypto;
exception
  when others then null;
end;
$$;

-- ---------------------------------------------------------------------------
-- tables
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  role text not null default 'user' check (role in ('user', 'admin')),
  balance_credits bigint not null default 0 check (balance_credits >= 0),
  wallet_vnd bigint not null default 0 check (wallet_vnd >= 0),
  is_banned boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  key_prefix text not null default 'sk-hub-',
  key_hash text not null unique,
  key_display text not null,
  quota_limit bigint,
  credits_used bigint not null default 0,
  rpm_limit int not null default 30 check (rpm_limit > 0),
  is_active boolean not null default true,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists api_keys_user_idx on public.api_keys (user_id, created_at desc);

create table if not exists public.upstream_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  base_url text not null default 'https://api.openai.com/v1',
  api_key text not null,
  quota_check_url text,
  is_active boolean not null default true,
  status text not null default 'healthy'
    check (status in ('healthy', 'cooldown', 'exhausted', 'invalid')),
  req_used int not null default 0,
  error_count int not null default 0,
  cooldown_until timestamptz,
  last_checked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists upstream_pick_idx
  on public.upstream_keys (is_active, last_used_at nulls first);
-- Ingest upserts on api_key, so the column has to be unique. A table created
-- before that index can already hold duplicates; drop the older rows (same key
-- range, newest wins) before the index is built, or the re-run aborts.
delete from public.upstream_keys a
  using public.upstream_keys b
 where a.api_key = b.api_key
   and (a.created_at, a.id) < (b.created_at, b.id);
create unique index if not exists upstream_keys_api_key_key on public.upstream_keys (api_key);

create table if not exists public.redemption_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  kind text not null default 'credits' check (kind in ('credits', 'wallet')),
  credits bigint not null check (credits > 0),
  max_uses int not null default 1 check (max_uses > 0),
  used_count int not null default 0,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  package_name text not null,
  amount_display text not null,
  credits bigint not null check (credits > 0),
  payment_method text not null,
  transaction_ref text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
-- One live order per transaction reference; a rejected order may be resubmitted.
-- Drop pre-existing duplicates (oldest goes) before the index is built.
delete from public.orders a
  using public.orders b
 where a.user_id = b.user_id
   and a.transaction_ref = b.transaction_ref
   and a.status <> 'rejected'
   and b.status <> 'rejected'
   and a.transaction_ref is not null
   and (a.created_at, a.id) < (b.created_at, b.id);
create unique index if not exists orders_user_ref_key
  on public.orders (user_id, transaction_ref)
  where status <> 'rejected' and transaction_ref is not null;

create table if not exists public.usage_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  api_key_id uuid references public.api_keys (id) on delete set null,
  upstream_key_id uuid references public.upstream_keys (id) on delete set null,
  endpoint text not null check (endpoint in ('openai', 'anthropic')),
  model text not null,
  prompt_tokens int not null default 0,
  completion_tokens int not null default 0,
  total_tokens int not null default 0,
  credits_charged bigint not null default 0,
  status_code int not null default 200,
  latency_ms int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists usage_logs_key_time_idx
  on public.usage_logs (api_key_id, created_at desc);
create index if not exists usage_logs_time_idx on public.usage_logs (created_at desc);
create index if not exists usage_logs_user_time_idx
  on public.usage_logs (user_id, created_at desc);

create table if not exists public.settings (
  key text primary key,
  value jsonb not null
);

-- ---------------------------------------------------------------------------
-- defaults
-- ---------------------------------------------------------------------------

insert into public.settings (key, value) values
  ('site_name', '"VxezeRouter"'),
  ('signup_bonus_credits', '2000'),
  ('pricing', '{"in_per_mtok": 300, "out_per_mtok": 900}'),
  ('payment_qr_url', '""'),
  ('payment_instructions', '"Transfer the amount, then submit the transaction reference below."'),
  ('admin_webhook_url', '""'),
  ('models', '[
    {"id": "gpt-4o-mini", "alias": "gpt-4o-mini", "upstream_model": "gpt-4o-mini", "name": "GPT-4o mini", "context_window": 128000, "price_in_per_mtok": 150, "price_out_per_mtok": 600, "active": true},
    {"id": "claude-sonnet-4", "alias": "claude-sonnet-4", "upstream_model": "claude-sonnet-4", "name": "Claude Sonnet 4", "context_window": 200000, "price_in_per_mtok": 300, "price_out_per_mtok": 1500, "active": true}
  ]')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- helpers / triggers
-- ---------------------------------------------------------------------------

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  first_user boolean;
  bonus bigint;
begin
  select not exists (select 1 from public.profiles) into first_user;
  begin
    select coalesce((value #>> '{}')::bigint, 0) into bonus
    from public.settings where key = 'signup_bonus_credits';
  exception when others then
    bonus := 0;
  end;

  insert into public.profiles (id, email, role, balance_credits)
  values (
    new.id,
    coalesce(new.email, ''),
    case when first_user then 'admin' else 'user' end,
    case when first_user then 0 else coalesce(bonus, 0) end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at
  before update on public.orders
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- atomic rpcs
-- ---------------------------------------------------------------------------

create or replace function public.bump_upstream_req(p_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.upstream_keys
     set req_used = req_used + 1,
         last_used_at = now()
   where id = p_id;
$$;

-- One bounded rolling window per key, independent of completed usage/billing logs.
create table if not exists public.api_key_rpm_admissions (
  api_key_id uuid primary key references public.api_keys (id) on delete cascade,
  admitted_at timestamptz[] not null default '{}'
);
alter table public.api_key_rpm_admissions enable row level security;
revoke all on public.api_key_rpm_admissions from public, anon, authenticated, service_role;

create or replace function public.check_key_rpm(p_api_key_id uuid, p_rpm_limit int)
returns boolean
language plpgsql
security definer
set search_path = public
volatile
as $$
declare
  key_limit int;
  checked_at timestamptz;
  recent timestamptz[];
begin
  if p_rpm_limit is null or p_rpm_limit <= 0 then
    return false;
  end if;

  -- Serialize admissions for this key even before its window row exists.
  select least(rpm_limit, p_rpm_limit) into key_limit
    from public.api_keys where id = p_api_key_id and is_active for update;
  if not found then
    return false;
  end if;
  -- Take time after any lock wait; now() is frozen at transaction start.
  checked_at := clock_timestamp();
  select coalesce(array_agg(t), '{}'::timestamptz[]) into recent
    from public.api_key_rpm_admissions a, unnest(a.admitted_at) t
    where a.api_key_id = p_api_key_id and t > checked_at - interval '60 seconds';
  if cardinality(recent) >= key_limit then
    return false;
  end if;

  insert into public.api_key_rpm_admissions (api_key_id, admitted_at)
    values (p_api_key_id, array_append(recent, checked_at))
    on conflict (api_key_id) do update set admitted_at = excluded.admitted_at;
  return true;
end;
$$;

create or replace function public.deduct_user_credits(
  p_user_id uuid,
  p_api_key_id uuid,
  p_amount bigint
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  remaining bigint;
begin
  update public.profiles
     set balance_credits = greatest(0, balance_credits - p_amount)
   where id = p_user_id
  returning balance_credits into remaining;

  update public.api_keys
     set credits_used = credits_used + p_amount,
         last_used_at = now()
   where id = p_api_key_id
     and user_id = p_user_id;

  return coalesce(remaining, 0);
end;
$$;

create or replace function public.redeem_code_atomic(p_user_id uuid, p_code text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  code_row public.redemption_codes;
  new_balance bigint;
begin
  select * into code_row
  from public.redemption_codes
  where code = upper(trim(p_code))
  for update;

  if code_row.id is null then
    raise exception 'CODE_NOT_FOUND';
  end if;
  if code_row.expires_at is not null and code_row.expires_at < now() then
    raise exception 'CODE_EXPIRED';
  end if;
  if code_row.used_count >= code_row.max_uses then
    raise exception 'CODE_EXHAUSTED';
  end if;

  update public.redemption_codes
     set used_count = used_count + 1
   where id = code_row.id;

  if code_row.kind = 'wallet' then
    update public.profiles
       set wallet_vnd = wallet_vnd + code_row.credits
     where id = p_user_id
    returning wallet_vnd into new_balance;
  else
    update public.profiles
       set balance_credits = balance_credits + code_row.credits
     where id = p_user_id
    returning balance_credits into new_balance;
  end if;

  return coalesce(new_balance, 0);
end;
$$;

create or replace function public.approve_order_atomic(p_order_id uuid)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  order_row public.orders;
  new_balance bigint;
begin
  update public.orders
     set status = 'approved'
   where id = p_order_id
     and status = 'pending'
  returning * into order_row;

  if order_row.id is null then
    raise exception 'ORDER_NOT_PENDING';
  end if;

  -- Re-derive the credits from the package instead of trusting the stored
  -- column: orders are inserted by the server, but the price table is the
  -- source of truth and a forged row should not mint its own balance.
  order_row.credits := case lower(trim(order_row.package_name))
    when 'starter' then 5000000
    when 'pro' then 22000000
    when 'scale' then 60000000
    else null
  end;
  if order_row.credits is null then
    raise exception 'UNKNOWN_ORDER_PACKAGE';
  end if;

  update public.profiles
     set balance_credits = balance_credits + order_row.credits
   where id = order_row.user_id
  returning balance_credits into new_balance;

  return new_balance;
end;
$$;

create or replace function public.prune_old_usage_logs(p_days int default 30)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  removed bigint;
begin
  delete from public.usage_logs
  where created_at < now() - make_interval(days => p_days);
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- One round trip for every counter the dashboards show. PostgREST aggregates
-- ("col.sum()") depend on a server setting that is not on for every project, so
-- the totals come from here instead. p_user null means "every user" (the public
-- status page); p_since null means "all time".
create or replace function public.usage_stats(p_user uuid, p_since timestamptz)
returns table (
  requests bigint,
  errors bigint,
  prompt_tokens bigint,
  completion_tokens bigint,
  total_tokens bigint,
  credits_charged bigint,
  avg_latency int
)
language sql
security definer
set search_path = public
as $$
  select
    count(*),
    count(*) filter (where l.status_code >= 400),
    coalesce(sum(l.prompt_tokens), 0),
    coalesce(sum(l.completion_tokens), 0),
    coalesce(sum(l.total_tokens), 0),
    coalesce(sum(l.credits_charged), 0),
    (coalesce(avg(l.latency_ms), 0))::int
  from public.usage_logs l
  where (p_user is null or l.user_id = p_user)
    and (p_since is null or l.created_at >= p_since)
$$;

-- Every RPC is security definer and trusts caller-supplied ids; only the
-- server (service role) may call them. Postgres grants EXECUTE to PUBLIC by
-- default, so the revoke must name PUBLIC too.
revoke execute on function public.bump_upstream_req(uuid) from public, anon, authenticated;
revoke execute on function public.check_key_rpm(uuid, int) from public, anon, authenticated;
revoke execute on function public.deduct_user_credits(uuid, uuid, bigint) from public, anon, authenticated;
revoke execute on function public.redeem_code_atomic(uuid, text) from public, anon, authenticated;
revoke execute on function public.approve_order_atomic(uuid) from public, anon, authenticated;
revoke execute on function public.prune_old_usage_logs(int) from public, anon, authenticated;
revoke execute on function public.usage_stats(uuid, timestamptz) from public, anon;
grant execute on function public.bump_upstream_req(uuid) to service_role;
grant execute on function public.check_key_rpm(uuid, int) to service_role;
grant execute on function public.deduct_user_credits(uuid, uuid, bigint) to service_role;
grant execute on function public.redeem_code_atomic(uuid, text) to service_role;
grant execute on function public.approve_order_atomic(uuid) to service_role;
grant execute on function public.prune_old_usage_logs(int) to service_role;
-- The dashboard reads its own totals through the session client, so this one
-- stays callable by authenticated too. It only returns counters, never rows.
grant execute on function public.usage_stats(uuid, timestamptz) to authenticated, service_role;

-- Defense in depth: admin-only RPC that is never legitimately called by a user.
create or replace function public.admin_adjust_credits(p_user uuid, p_amount bigint)
returns table (balance_credits bigint, delta bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  before_balance bigint;
  after_balance bigint;
begin
  select p.balance_credits into before_balance
  from public.profiles p
  where p.id = p_user
  for update;

  if before_balance is null then
    raise exception 'USER_NOT_FOUND';
  end if;

  update public.profiles
     set balance_credits = greatest(0, before_balance + p_amount)
   where id = p_user
  returning public.profiles.balance_credits into after_balance;

  return query select after_balance, after_balance - before_balance;
end;
$$;
revoke execute on function public.admin_adjust_credits(uuid, bigint) from public, anon, authenticated;
grant execute on function public.admin_adjust_credits(uuid, bigint) to service_role;

-- Probe results from the admin "Test / Sync all" run. A null status means the
-- probe itself was inconclusive (unknown model, wrong route): keep the stored
-- health and error counter, only stamp last_checked_at. A real result replaces
-- both; healthy resets the error counter, anything else increments it.
create or replace function public.mark_upstream_probe(
  p_id uuid,
  p_status text,
  p_cooldown_until timestamptz
)
returns void
language sql
security definer
set search_path = public
as $$
  update public.upstream_keys
     set status = coalesce(p_status, status),
         cooldown_until = case
                            when p_status is null then cooldown_until
                            else p_cooldown_until
                          end,
         error_count = case
                         when p_status is null then error_count
                         when p_status = 'healthy' then 0
                         else error_count + 1
                       end,
         last_checked_at = now()
   where id = p_id;
$$;
revoke execute on function public.mark_upstream_probe(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.mark_upstream_probe(uuid, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- providers, models, shop
-- ---------------------------------------------------------------------------

-- A provider is one upstream origin plus how it wants credentials (bearer token
-- or x-api-key). Keys live in upstream_keys under a provider, a model points at
-- a provider, and the gateway only offers that provider's keys. provider_id may
-- stay null on both tables: a null provider means "whatever key is healthy",
-- which is also how rows created before providers existed keep working.
create table if not exists public.providers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  base_url text not null,
  auth_style text not null default 'bearer'
    check (auth_style in ('bearer', 'x-api-key')),
  chat_path text not null default '/chat/completions',
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.upstream_keys
  add column if not exists provider_id uuid references public.providers (id) on delete set null;
create index if not exists upstream_provider_idx
  on public.upstream_keys (provider_id, is_active, status);

-- Models moved from the settings JSON blob into their own table so the admin UI
-- can point each one at a provider (or a single pinned key) without rewriting an
-- array. settings.models stays readable as the fallback for older rows.
create table if not exists public.models (
  id uuid primary key default gen_random_uuid(),
  alias text not null unique,
  name text not null,
  provider_id uuid references public.providers (id) on delete set null,
  upstream_key_id uuid references public.upstream_keys (id) on delete set null,
  upstream_model text not null,
  context_window int not null default 8192 check (context_window > 0),
  price_in_per_mtok int not null default 100 check (price_in_per_mtok >= 0),
  price_out_per_mtok int not null default 300 check (price_out_per_mtok >= 0),
  is_active boolean not null default true,
  sort int not null default 100,
  created_at timestamptz not null default now()
);
create index if not exists models_active_idx on public.models (is_active, sort);

insert into public.models
  (alias, name, upstream_model, context_window,
   price_in_per_mtok, price_out_per_mtok, is_active)
select coalesce(nullif(m.alias, ''), m.id), coalesce(nullif(m.name, ''), m.id),
       coalesce(nullif(m.upstream_model, ''), m.id),
       greatest(coalesce(m.context_window, 8192), 1),
       greatest(coalesce(m.price_in_per_mtok, 100), 0),
       greatest(coalesce(m.price_out_per_mtok, 300), 0),
       coalesce(m.active, true)
  from jsonb_to_recordset(
         coalesce((select value from public.settings where key = 'models'), '[]'::jsonb)
       ) as m(id text, alias text, name text, upstream_model text, context_window int,
              price_in_per_mtok int, price_out_per_mtok int, active boolean)
 where not exists (select 1 from public.models)
on conflict (alias) do nothing;

-- Shop catalogue. Prices are in VND; credits is what the pack mints.
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  category text not null default 'credits',
  credits bigint not null check (credits > 0),
  price_vnd bigint not null check (price_vnd > 0),
  list_price_vnd bigint,
  badge text,
  blurb text not null default '',
  features jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  sort int not null default 100,
  created_at timestamptz not null default now()
);

insert into public.products
  (slug, name, category, credits, price_vnd, list_price_vnd, badge, blurb, features, sort)
values
  ('trial', 'Trial pack', 'credits', 1000000, 15000, 20000, 'Thử trước',
   'Đủ để chạy vài chục lượt gọi mọi model.', '["1M credits","mọi model","giao ngay"]', 10),
  ('starter', 'Starter pack', 'credits', 5000000, 59000, 79000, 'Phổ biến',
   'Mức khởi động cho app cá nhân.', '["5M credits","mọi model","30 RPM mỗi key"]', 20),
  ('pro', 'Pro pack', 'credits', 22000000, 199000, 279000, 'Tiết kiệm 10%',
   'Dùng hằng ngày cho app thật.', '["22M credits","mọi model","failover ưu tiên"]', 30),
  ('scale', 'Scale pack', 'credits', 60000000, 449000, 649000, 'Tiết kiệm 20%',
   'Streaming nặng và job batch.', '["60M credits","mọi model","giới hạn cao nhất"]', 40)
on conflict (slug) do nothing;

-- Buys a pack from the wallet. The wallet balance is the only guard: the whole
-- update is one statement, so two concurrent buys cannot overdraw it.
create or replace function public.purchase_product_atomic(p_user uuid, p_product uuid)
returns table (balance_credits bigint, wallet_vnd bigint, credits_added bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  product_row public.products;
  new_wallet bigint;
  new_credits bigint;
  order_id uuid;
begin
  select * into product_row
  from public.products
  where id = p_product and is_active
  for share;

  if product_row.id is null then
    raise exception 'PRODUCT_NOT_FOUND';
  end if;

  -- The OUT columns share their names with profiles columns, so every
  -- reference to a table column below is aliased: otherwise plpgsql cannot
  -- tell the variable from the column and the call fails with 42702.
  update public.profiles as p
     set wallet_vnd = p.wallet_vnd - product_row.price_vnd
   where p.id = p_user
     and p.wallet_vnd >= product_row.price_vnd
  returning p.wallet_vnd into new_wallet;

  if new_wallet is null then
    raise exception 'INSUFFICIENT_WALLET';
  end if;

  update public.profiles as p
     set balance_credits = p.balance_credits + product_row.credits
   where p.id = p_user
  returning p.balance_credits into new_credits;

  insert into public.orders
    (user_id, package_name, amount_display, credits, payment_method, status)
  values
    (p_user, product_row.name,
     to_char(product_row.price_vnd, 'FM999G999G999') || ' VND',
     product_row.credits, 'wallet', 'approved')
  returning id into order_id;

  return query select new_credits, new_wallet, product_row.credits;
end;
$$;

create or replace function public.admin_wallet_adjust(p_user uuid, p_amount bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  new_wallet bigint;
begin
  update public.profiles
     set wallet_vnd = greatest(0, wallet_vnd + p_amount)
   where id = p_user
  returning public.profiles.wallet_vnd into new_wallet;
  return coalesce(new_wallet, 0);
end;
$$;

-- Both shop RPCs are service-role only. The revokes and grants must follow the
-- definitions: revoking before the function exists aborts the whole script.
revoke execute on function public.purchase_product_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.purchase_product_atomic(uuid, uuid) to service_role;
revoke execute on function public.admin_wallet_adjust(uuid, bigint) from public, anon, authenticated;
grant execute on function public.admin_wallet_adjust(uuid, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- rls
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.api_keys enable row level security;
alter table public.upstream_keys enable row level security;
alter table public.redemption_codes enable row level security;
alter table public.orders enable row level security;
alter table public.usage_logs enable row level security;
alter table public.settings enable row level security;
alter table public.providers enable row level security;
alter table public.models enable row level security;
alter table public.products enable row level security;
revoke all on public.providers from anon, authenticated;
revoke all on public.models from anon, authenticated;
revoke all on public.products from anon, authenticated;

drop policy if exists profiles_self_select on public.profiles;
create policy profiles_self_select on public.profiles
  for select using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles
  for update using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- RLS alone would let a user PATCH their own role / balance_credits / ban flag
-- through PostgREST. The app writes profiles with the service role only, so
-- lock column writes down to that path and keep a guard trigger as defense in
-- depth for anything that still writes as the user.
revoke update on public.profiles from anon, authenticated;

create or replace function public.profiles_guard_cols()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.role is distinct from old.role
       or new.balance_credits is distinct from old.balance_credits
       or new.is_banned is distinct from old.is_banned then
      raise exception 'FORBIDDEN_PROFILE_COLUMNS';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_cols on public.profiles;
create trigger profiles_guard_cols
  before update on public.profiles
  for each row execute function public.profiles_guard_cols();

-- Key creation and changes go through the validated server routes, never PostgREST.
drop policy if exists api_keys_owner on public.api_keys;
create policy api_keys_owner on public.api_keys
  for select using (user_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.api_keys from public, anon, authenticated;
-- Also remove column grants: table-level REVOKE does not remove these.
revoke insert (id, user_id, name, key_prefix, key_hash, key_display, quota_limit,
  credits_used, rpm_limit, is_active, last_used_at, created_at),
  update (id, user_id, name, key_prefix, key_hash, key_display, quota_limit,
  credits_used, rpm_limit, is_active, last_used_at, created_at)
  on public.api_keys from public, anon, authenticated;
grant select, insert, update, delete on public.api_keys to service_role;

drop policy if exists orders_owner on public.orders;
create policy orders_owner on public.orders
  for select using (user_id = auth.uid() or public.is_admin());

-- The server writes orders (it resolves the package), so a direct PostgREST
-- insert cannot pick its own credits. Keep the policy off entirely.
drop policy if exists orders_owner_insert on public.orders;
revoke insert on public.orders from anon, authenticated;

drop policy if exists orders_admin_update on public.orders;
create policy orders_admin_update on public.orders
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists usage_logs_owner on public.usage_logs;
create policy usage_logs_owner on public.usage_logs
  for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists upstream_admin on public.upstream_keys;
create policy upstream_admin on public.upstream_keys
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists codes_admin on public.redemption_codes;
create policy codes_admin on public.redemption_codes
  for all using (public.is_admin()) with check (public.is_admin());

-- codes_admin is the only reader: every signed-in user seeing every unused
-- code would let them redeem what is not theirs.
drop policy if exists codes_read on public.redemption_codes;

-- Public settings are readable so the shop can render payment details. The
-- admin webhook URL is a bearer credential (e.g. a Telegram bot token in the
-- path), so it is admin-only.
drop policy if exists settings_read on public.settings;
create policy settings_read on public.settings
  for select using (key <> 'admin_webhook_url' or public.is_admin());

drop policy if exists settings_admin_write on public.settings;
create policy settings_admin_write on public.settings
  for all using (public.is_admin()) with check (public.is_admin());
