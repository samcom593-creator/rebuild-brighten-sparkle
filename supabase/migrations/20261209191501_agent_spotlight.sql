-- Daily Agent Spotlight (Sam, 2026-12-09): one agent a day, photo required, with a
-- piece of their own advice from a team meeting when one is on record.
-- Names and deal counts only. Never a person's dollars.

create table if not exists public.agent_advice_clips (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  quote text not null,
  audio_url text,
  said_on date,
  source text,
  created_at timestamptz not null default now(),
  unique (agent_id, quote)
);
alter table public.agent_advice_clips enable row level security;

create table if not exists public.agent_spotlights (
  spotlight_date date primary key,
  agent_id uuid not null references public.agents(id) on delete cascade,
  stats jsonb not null default '{}'::jsonb,
  clip_id uuid references public.agent_advice_clips(id) on delete set null,
  delivered jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.agent_spotlights enable row level security;
create index if not exists agent_spotlights_agent_idx on public.agent_spotlights (agent_id, spotlight_date desc);

revoke all on public.agent_advice_clips, public.agent_spotlights from anon, authenticated;

-- Everyone with a credited sale in the 30 days up to p_day, ranked for the spotlight.
-- Round-robin: whoever was spotlighted longest ago (or never) goes first, then recent deals.
create or replace function galaxy_operations.agent_spotlight_pool(p_day date)
returns table(agent_id uuid, name text, photo_url text, deals_7 integer, deals_30 integer,
              last_deal date, last_spotlight date, since date)
language sql stable security definer set search_path to ''
as $function$
  with deals as (
    select coalesce(m.canonical_agent_id, p.agent_id) as person_id,
           (count(*) filter (where p.posted_date > p_day - 7))::integer as deals_7,
           count(*)::integer as deals_30,
           max(p.posted_date) as last_deal
    from public.v_production_canonical p
    left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
    where p.posted_date > p_day - 30 and p.posted_date <= p_day and p.annual_premium > 0
      and p.origin is distinct from 'external_daily_gap'
    group by 1
  )
  select a.id, btrim(a.display_name),
         coalesce(nullif(btrim(pr.avatar_url),''), nullif(btrim(pr.photo_url),'')),
         d.deals_7, d.deals_30, d.last_deal,
         (select max(s.spotlight_date) from public.agent_spotlights s where s.agent_id = a.id and s.spotlight_date < p_day),
         a.start_date
  from deals d
  join public.agents a on a.id = d.person_id
  left join lateral (
    select p.avatar_url, p.photo_url from public.profiles p
    where (p.id = a.profile_id or p.user_id = a.user_id)
      and (length(btrim(coalesce(p.avatar_url,''))) >= 10 or length(btrim(coalesce(p.photo_url,''))) >= 10)
    order by (p.id = a.profile_id) desc nulls last, p.id limit 1
  ) pr on true
  where a.status::text = 'active'
    and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
    and nullif(btrim(a.display_name), '') is not null
    and not public.is_placeholder_agent(a.agent_code, a.user_id)
    and not public.fn_agent_is_roster_excluded(a.id)
    and not exists (select 1 from public.user_roles r where r.user_id = a.user_id and r.role::text = 'admin')
$function$;

-- Picks (once) and returns the spotlight for p_day. Photo is required. Returns null when
-- nobody with a photo has a credited sale in the last 30 days.
create or replace function galaxy_operations.pick_agent_spotlight(p_day date default (now() at time zone 'America/Phoenix')::date)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare v_pick record; v_clip uuid;
begin
  if not exists (select 1 from public.agent_spotlights s where s.spotlight_date = p_day) then
    select * into v_pick from galaxy_operations.agent_spotlight_pool(p_day) p
    where p.photo_url is not null
    order by p.last_spotlight asc nulls first, p.deals_7 desc, p.deals_30 desc, p.last_deal desc nulls last, p.agent_id
    limit 1;
    if v_pick.agent_id is null then return null; end if;
    select c.id into v_clip from public.agent_advice_clips c
    where c.agent_id = v_pick.agent_id order by c.said_on desc nulls last, c.created_at desc limit 1;
    insert into public.agent_spotlights (spotlight_date, agent_id, stats, clip_id)
    values (p_day, v_pick.agent_id,
            jsonb_strip_nulls(jsonb_build_object('deals_7', v_pick.deals_7, 'deals_30', v_pick.deals_30, 'since', v_pick.since)),
            v_clip)
    on conflict (spotlight_date) do nothing;
  end if;
  return galaxy_operations.agent_spotlight_card(p_day);
end
$function$;

-- The card for the latest spotlight on or before p_day.
create or replace function galaxy_operations.agent_spotlight_card(p_day date)
returns jsonb
language sql stable security definer set search_path to ''
as $function$
  select jsonb_build_object(
    'day', s.spotlight_date,
    'agent_id', a.id,
    'name', btrim(a.display_name),
    'first_name', split_part(btrim(a.display_name), ' ', 1),
    'photo_url', (select coalesce(nullif(btrim(p.avatar_url),''), nullif(btrim(p.photo_url),''))
                  from public.profiles p
                  where (p.id = a.profile_id or p.user_id = a.user_id)
                    and (length(btrim(coalesce(p.avatar_url,''))) >= 10 or length(btrim(coalesce(p.photo_url,''))) >= 10)
                  order by (p.id = a.profile_id) desc nulls last, p.id limit 1),
    'stats', s.stats,
    'advice', (select jsonb_build_object('quote', c.quote, 'audio_url', c.audio_url, 'said_on', c.said_on, 'source', c.source)
               from public.agent_advice_clips c where c.id = s.clip_id),
    'delivered', s.delivered)
  from public.agent_spotlights s
  join public.agents a on a.id = s.agent_id
  where s.spotlight_date <= p_day
  order by s.spotlight_date desc limit 1
$function$;

-- What the signed-in site shows: the current spotlight, and whether the viewer still
-- needs a photo to be picked.
create or replace function public.get_agent_spotlight()
returns jsonb
language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_day date := (now() at time zone 'America/Phoenix')::date;
  v_card jsonb;
  v_me record;
begin
  if auth.uid() is null or (public.leaderboard_viewer_is_teammate() or public.is_sam()) is not true then
    raise exception 'Access denied' using errcode = '42501';
  end if;
  v_card := galaxy_operations.agent_spotlight_card(v_day);
  select p.agent_id, p.photo_url is not null as has_photo into v_me
  from galaxy_operations.agent_spotlight_pool(v_day) p
  join public.agents a on a.id = p.agent_id
  where a.user_id = auth.uid() limit 1;
  return jsonb_build_object(
    'spotlight', case when v_card is null then null else v_card - 'delivered' end,
    'viewer', jsonb_build_object(
      'is_spotlight', v_card is not null and v_me.agent_id is not null and (v_card->>'agent_id')::uuid = v_me.agent_id,
      'in_line', coalesce(v_me.has_photo, false),
      'photo_needed', v_me.agent_id is not null and not v_me.has_photo));
end
$function$;

revoke all on function galaxy_operations.agent_spotlight_pool(date) from public, anon, authenticated;
revoke all on function galaxy_operations.pick_agent_spotlight(date) from public, anon, authenticated;
revoke all on function galaxy_operations.agent_spotlight_card(date) from public, anon, authenticated;
revoke all on function public.get_agent_spotlight() from public, anon;
grant execute on function public.get_agent_spotlight() to authenticated;
grant execute on function galaxy_operations.pick_agent_spotlight(date), galaxy_operations.agent_spotlight_card(date),
  galaxy_operations.agent_spotlight_pool(date) to service_role;

-- Advice on record from the 2026-11-30 team meeting (their own words, lightly trimmed).
insert into public.agent_advice_clips (agent_id, quote, audio_url, said_on, source)
select v.agent_id, v.quote, v.audio_url, date '2026-11-30', 'Team meeting, Nov 30'
from (values
  ('95759777-1432-4210-8e9b-f174d79685a2'::uuid,
   'The more sales calls you listen to, the more you know about sales, the more objections you can overcome, and the sales just start being easier. If you put in the work every single day, go over the repetition, the results will show.',
   'https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/public/team-voices/2026-11-30/jontay-taylor.mp3'),
  ('b541becd-0c94-49f6-8186-316a2caa9d07'::uuid,
   'You can''t dwell on that. If you dwell on it, you won''t be as confident on the next presentation, and it''s going to show in your tonality. The next client is always a fresh start.',
   'https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/public/team-voices/2026-11-30/edwin-ac-lumor.mp3')
) as v(agent_id, quote, audio_url)
where exists (select 1 from public.agents a where a.id = v.agent_id)
on conflict (agent_id, quote) do nothing;
