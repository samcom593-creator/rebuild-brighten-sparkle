-- An owner-reported sale awaiting a carrier application number is a separate
-- posted record, NOT a native deal, commission, issue, or paid production.
-- The private source stays linked to its existing pipeline client. The public
-- leaderboard read returns only producer, reported AP, date, and opaque post ID.
create table if not exists galaxy_operations.owner_reported_pending_deal_posts (
  id uuid primary key default gen_random_uuid(),
  pipeline_client_id uuid not null unique references public.agentlink_clients(id),
  agent_id uuid not null references public.agents(id),
  reported_on date not null default (now() at time zone 'America/Phoenix')::date,
  posted_at timestamptz not null default now(),
  annual_premium numeric(12,2) not null check (annual_premium > 0),
  quote_reference text not null check (btrim(quote_reference) <> ''),
  published_by uuid not null,
  resolved_at timestamptz,
  resolution text,
  check ((resolved_at is null) = (resolution is null))
);
alter table galaxy_operations.owner_reported_pending_deal_posts enable row level security;
revoke all on galaxy_operations.owner_reported_pending_deal_posts from public, anon, authenticated;

-- This RPC deliberately does not expose the client, original quote reference,
-- phone, date of birth, coverage details, or even the pipeline client ID.
create or replace function public.leaderboard_owner_reported_pending_deals(p_start date, p_end date)
returns table(post_id uuid, producer_name text, reported_ap numeric, reported_on date)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(nullif(btrim(canonical.display_name), ''), nullif(btrim(a.display_name), ''), 'Producer'), p.annual_premium, p.reported_on
  from galaxy_operations.owner_reported_pending_deal_posts p
  join public.agents a on a.id = p.agent_id
  left join public.agents canonical on canonical.id = a.canonical_agent_id
  join public.agentlink_clients c on c.id = p.pipeline_client_id and c.agent_id = p.agent_id
  where auth.uid() is not null
    and (public.is_sam() or public.leaderboard_viewer_is_teammate()) is true
    and p_start is not null and p_end is not null and p_end > p_start and p_end - p_start <= 62
    and p.reported_on >= p_start and p.reported_on < p_end
    and p.resolved_at is null and nullif(btrim(c.policy_number), '') is null
    and not exists (
      select 1 from public.deals d
      join public.agents writer on writer.id = d.agent_id
      where coalesce(writer.canonical_agent_id, writer.id) = coalesce(a.canonical_agent_id, a.id) and d.duplicate_of_deal_id is null
        and lower(coalesce(d.status, '')) <> 'draft'
        and (d.pipeline_client_id = c.insuracloud_pipeline_client_id
          or (lower(btrim(d.client_first_name)) = lower(btrim(c.first_name))
            and lower(btrim(d.client_last_name)) = lower(btrim(c.last_name))
            and public.consumer_phone10(d.client_phone) = public.consumer_phone10(c.phone)
            and abs(coalesce(d.annual_premium, 0) - p.annual_premium) <= 1
            and abs((d.posted_at at time zone 'America/Phoenix')::date - p.reported_on) <= 7))
    )
  order by p.posted_at desc, p.id
$$;
revoke all on function public.leaderboard_owner_reported_pending_deals(date, date) from public, anon;
grant execute on function public.leaderboard_owner_reported_pending_deals(date, date) to authenticated;
