drop function if exists public.usage_stats(uuid, timestamptz);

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

revoke execute on function public.usage_stats(uuid, timestamptz) from public, anon;
grant execute on function public.usage_stats(uuid, timestamptz) to authenticated, service_role;
