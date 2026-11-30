-- Providers, models table and the wallet shop.
--
-- providers  : one upstream origin + its auth style
-- models     : the routing table (alias -> provider / pinned key)
-- products   : shop catalogue, priced in VND
-- wallet_vnd : money balance topped up by redeem codes (Bitcoin later)

alter table public.profiles
  add column if not exists wallet_vnd bigint not null default 0
    check (wallet_vnd >= 0);

alter table public.redemption_codes
  add column if not exists kind text not null default 'credits'
    check (kind in ('credits', 'wallet'));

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

-- redeem_code_atomic v2: a wallet code mints money instead of credits.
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

revoke execute on function public.purchase_product_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.purchase_product_atomic(uuid, uuid) to service_role;
revoke execute on function public.admin_wallet_adjust(uuid, bigint) from public, anon, authenticated;
grant execute on function public.admin_wallet_adjust(uuid, bigint) to service_role;

alter table public.providers enable row level security;
alter table public.models enable row level security;
alter table public.products enable row level security;
revoke all on public.providers from anon, authenticated;
revoke all on public.models from anon, authenticated;
revoke all on public.products from anon, authenticated;
