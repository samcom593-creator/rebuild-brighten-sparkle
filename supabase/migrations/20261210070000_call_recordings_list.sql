-- Learn > My recordings / Team recordings (Sam, 2026-12-09: "All calls should be recorded and saved as transcripts.
-- Within the manager's portal, go to learn mode, team recordings, see their team recordings; agents see their own.")
--
-- One list for both views. Rows are calls that have a stored recording (readymode_call_audio: Galaxy Dialer calls are
-- written there every 5 minutes by ~/business-ops/galaxy-dialer/scripts/recordings-ingest.py, tagged
-- raw.source = 'galaxy_dialer'). Audio is never returned here: the page plays it through the existing
-- readymode-recording-url function, which signs a short-lived link only after call_audio_for() says yes.
--
-- Who sees what (same rule as call_audio_for):
--   mine  the caller's own agent row(s) and confirmed extra dialer logins.
--   team  the owner (is_sam, or any admin via is_owner) sees every call, including test seats with no agent; a manager sees their downline
--         (get_downline_agent_ids via my_downline_agent_ids), minus their own calls, which live under "mine".
-- Transcripts: the owner reads the original. Everyone else reads it with numbers removed, matching the
-- numbers-muted audio they hear.

create or replace function public.call_recordings_list(p_view text default 'mine', p_limit integer default 60, p_before timestamptz default null)
returns table (
  call_id uuid,
  call_started_at timestamptz,
  agent_id uuid,
  agent_name text,
  dialer_login text,
  source text,
  campaign_name text,
  disposition text,
  duration_seconds integer,
  lead_first_name text,
  transcript jsonb,
  numbers_hidden boolean
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with me as (
    select (public.is_sam() or public.is_owner()) as owner,
           array(select g.id from public.agents g where g.user_id = auth.uid())
             || array(select x from public.my_additional_readymode_agent_ids() x) as mine
  ),
  team as (select d.agent_id from public.my_downline_agent_ids() d)
  select c.id, c.call_started_at, c.agent_id,
         coalesce(nullif(btrim(ag.display_name), ''), c.agent_raw),
         c.agent_raw,
         case when c.raw->>'source' = 'galaxy_dialer' then 'galaxy_dialer' else 'readymode' end,
         c.campaign_name, c.disposition,
         coalesce(a.duration_seconds, c.duration_seconds),
         c.lead_first_name,
         case when me.owner then coalesce(t.segments, '[]'::jsonb) else (
           select coalesce(jsonb_agg(
                    case when jsonb_typeof(s) = 'object' and s ? 'text' then
                      jsonb_set(s, '{text}', to_jsonb(regexp_replace(regexp_replace(s->>'text', '\d', '#', 'g'),
                        '\m(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\M',
                        '#', 'gi')))
                    else s end order by e.ord), '[]'::jsonb)
           from jsonb_array_elements(case when jsonb_typeof(t.segments) = 'array' then t.segments else '[]'::jsonb end) with ordinality e(s, ord)
         ) end,
         not me.owner
  from public.readymode_call_audio a
  join public.readymode_dialer_calls c on c.id = a.call_id
  left join public.agents ag on ag.id = c.agent_id
  left join lateral (
    select x.segments from public.readymode_call_transcripts x where x.call_id = c.id order by x.transcribed_at desc limit 1
  ) t on true
  cross join me
  where auth.uid() is not null
    and (p_before is null or c.call_started_at < p_before)
    and case
          when p_view = 'team' then me.owner
            or (c.agent_id in (select team.agent_id from team) and not (c.agent_id = any (me.mine)))
          else c.agent_id = any (me.mine)
        end
  order by c.call_started_at desc nulls last
  limit least(greatest(coalesce(p_limit, 60), 1), 200)
$$;

revoke all on function public.call_recordings_list(text, integer, timestamptz) from public, anon;
grant execute on function public.call_recordings_list(text, integer, timestamptz) to authenticated;

comment on function public.call_recordings_list(text, integer, timestamptz) is
  'Learn > My recordings (p_view mine) and Team recordings (p_view team). Owner: every call, original transcript. Manager: downline. Agent: own calls. Non-owner transcripts have numbers removed. Audio goes through readymode-recording-url / call_audio_for.';

-- The owner plays every call. is_sam() admits only Sam's first login (71826bba); the login he uses every day
-- (811fc5f4, admin) was admitted only to its own downline, so most agents' calls said "not published for your
-- account". The owner branch now also admits an admin (is_owner: today exactly Sam's two logins) holding a live
-- session, the same session proof is_sam() requires. Everything else is unchanged from 20261203061500.
create or replace function public.call_audio_for(p_call_ids uuid[])
returns table(call_id uuid, path text, variant text, duration_seconds integer, muted_ranges jsonb)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with me as (
    select (public.is_sam() or (public.is_owner()
              and exists (select 1 from auth.sessions s where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid))) as lead,
           public.is_active_agent_login() as active
  )
  select a.call_id,
    case when me.lead then coalesce(a.raw_path, a.redacted_path) when own.yes then a.redacted_path else tc.audio_path end,
    case when me.lead and a.raw_path is not null then 'full' when me.lead or own.yes then 'numbers_muted' else 'client_data_removed' end,
    a.duration_seconds,
    case when me.lead and a.raw_path is not null then '[]'::jsonb when me.lead or own.yes then a.muted_ranges else tc.muted_ranges end
  from public.readymode_call_audio a
  join public.readymode_dialer_calls c on c.id = a.call_id
  left join public.call_training_team_copy tc on tc.call_id = a.call_id
  cross join me
  cross join lateral (
    select (c.agent_id in (select d.agent_id from public.my_downline_agent_ids() d)
         or c.agent_id in (select g.id from public.agents g where g.user_id = auth.uid()) or c.agent_id in (select public.my_additional_readymode_agent_ids()) or public.pipeline_shared_call(c.id)) as yes) own
  where a.call_id = any (p_call_ids)
    and (me.lead or own.yes or (me.active and a.team_visible and tc.audio_path is not null))
$function$;
