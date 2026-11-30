-- discord-webhook-notify verifies an authenticated production outbox receipt
-- before making this exact service-role call while Discord is paused.
create or replace function public.should_post_to_discord(
  p_category text default 'default',
  p_max_per_hour integer default 5
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_paused boolean;
  v_bucket timestamptz;
  v_count integer;
begin
  select value::boolean into v_paused
  from public.system_settings where key = 'discord_notifications_paused';

  if coalesce(v_paused, false) and not (
    current_user = 'service_role'
    and p_category is not distinct from 'deal_closed'
    and p_max_per_hour is not distinct from 1000
    and exists (
      select 1 from public.system_settings
      where key = 'discord_deal_celebrations_enabled' and value = 'true'
    )
  ) then return false; end if;

  v_bucket := date_trunc('hour', now());
  insert into public.discord_rate_limit (bucket_start, category, posts_made, last_post_at)
  values (v_bucket, p_category, 1, now())
  on conflict (bucket_start, category) do update
  set posts_made = discord_rate_limit.posts_made + 1, last_post_at = now()
  where discord_rate_limit.posts_made < p_max_per_hour
  returning posts_made into v_count;

  if v_count is not null then return true; end if;

  update public.discord_rate_limit
  set posts_suppressed = posts_suppressed + 1, last_suppressed_at = now()
  where bucket_start = v_bucket and category = p_category;
  return false;
end;
$$;
