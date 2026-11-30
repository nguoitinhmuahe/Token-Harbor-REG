-- Repair purchase_product_atomic: the first version referenced columns whose
-- names collide with the function's OUT parameters (wallet_vnd, balance_credits),
-- so every call failed with 42702 "column reference is ambiguous". Alias the
-- target table so each reference resolves to the column, not the variable.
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

revoke execute on function public.purchase_product_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.purchase_product_atomic(uuid, uuid) to service_role;