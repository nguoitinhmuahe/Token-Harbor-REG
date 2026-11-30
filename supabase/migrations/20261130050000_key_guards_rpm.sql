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

-- One bounded rolling window per key, independent of completed usage/billing logs.
create table public.api_key_rpm_admissions (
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
revoke execute on function public.check_key_rpm(uuid, int) from public, anon, authenticated;
grant execute on function public.check_key_rpm(uuid, int) to service_role;
