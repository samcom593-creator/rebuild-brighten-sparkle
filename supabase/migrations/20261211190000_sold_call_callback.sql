-- Sam 2026-12-11: "Major said one of his recent calls that he sold, the client data is blocked out and he has no
-- way to call it." Meja Maka (mmaka) sold David B. (WI) at 11:15 Phoenix. On My recordings the call showed only the
-- first name, every digit in the transcript as #, and no number; the dial pad's "My calls" keeps the 20 newest
-- numbers, so the sale had dropped off there after 20 more dials.
--
-- 1) call_recordings_list also returns the client's last name and 10-digit phone for each row the viewer may see
--    (their own calls; every call for the owner). The number is withheld when it is on our do-not-call records or
--    the call was dispositioned do-not-call. Transcript digits stay hidden from agents (SSN, bank, card numbers).
-- 2) galaxy_my_dialer_recent_calls keeps every sale and call-back from the last 7 days, past the 20 newest numbers,
--    listed right after call-backs. A call still in progress (no result yet) no longer sorts above them.

drop function if exists public.call_recordings_list(text, integer, timestamp with time zone);

create function public.call_recordings_list(p_view text default 'mine'::text, p_limit integer default 60, p_before timestamp with time zone default null::timestamp with time zone)
 returns table(call_id uuid, call_started_at timestamp with time zone, agent_id uuid, agent_name text, dialer_login text, source text, campaign_name text, disposition text, duration_seconds integer, lead_first_name text, transcript jsonb, numbers_hidden boolean, lead_last_name text, lead_phone10 text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as (
    select (public.is_sam() or public.is_owner()) as owner,
           array(select g.id from public.agents g where g.user_id = auth.uid())
             || array(select x from public.my_additional_readymode_agent_ids() x) as mine
  )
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
         not me.owner,
         c.lead_last_name,
         case when length(p.phone10) = 10
                and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = p.phone10)
                and coalesce(c.disposition, '') !~* '^(dnc|do not call)'
              then p.phone10 end
  from public.readymode_call_audio a
  join public.readymode_dialer_calls c on c.id = a.call_id
  left join public.agents ag on ag.id = c.agent_id
  left join lateral (
    select x.segments from public.readymode_call_transcripts x where x.call_id = c.id order by x.transcribed_at desc limit 1
  ) t on true
  cross join lateral (
    select coalesce(nullif(c.lead_phone10, ''), right(regexp_replace(coalesce(c.lead_phone, ''), '\D', '', 'g'), 10)) as phone10
  ) p
  cross join me
  where auth.uid() is not null
    and (p_before is null or c.call_started_at < p_before)
    and case when p_view = 'team' then me.owner else c.agent_id = any (me.mine) end
  order by c.call_started_at desc nulls last
  limit least(greatest(coalesce(p_limit, 60), 1), 200)
$function$;

revoke all on function public.call_recordings_list(text, integer, timestamp with time zone) from public, anon;
grant execute on function public.call_recordings_list(text, integer, timestamp with time zone) to authenticated, service_role;

create or replace function public.galaxy_my_dialer_recent_calls()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with me as (
    select l.dialer_user from public.dialer_agent_logins l
    where l.user_id = (select auth.uid()) and l.active
    limit 1
  ),
  calls as (
    select right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) as phone10,
           g.first_name, g.last_name, g.state, g.lead_id, g.status, g.talk_seconds, g.created_at
    from public.dialer_call_log g, me
    where g.dialer_user = me.dialer_user
      and g.created_at > now() - interval '7 days'
  ),
  latest as (
    select distinct on (c.phone10) c.*,
           exists (select 1 from calls s where s.phone10 = c.phone10 and s.status = 'SALE') as sold
    from calls c
    where length(c.phone10) = 10
    order by c.phone10, c.created_at desc
  ),
  allowed as (
    select x.*, row_number() over (order by x.created_at desc) as rn from latest x
    where not exists (select 1 from public.lead_contact_dnc d where d.phone10 = x.phone10)
      and not exists (select 1 from calls c where c.phone10 = x.phone10 and c.status = 'DNC')
      and not exists (select 1 from public.readymode_dialer_calls r where r.lead_phone10 = x.phone10 and r.disposition ilike 'do not call%')
  ),
  kept as (
    -- the 20 newest numbers, plus every sale and call-back of the week however far down they are
    select * from allowed where rn <= 20 or status = 'CALLBK' or sold
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'phone10', a.phone10,
           'first_name', a.first_name,
           'last_name', a.last_name,
           'state', a.state,
           'lead_id', a.lead_id,
           'at', a.created_at,
           'callback', coalesce(a.status = 'CALLBK', false),
           'status', case when a.sold then 'SALE' else a.status end,
           'talk_seconds', a.talk_seconds)
         order by coalesce(a.status = 'CALLBK', false) desc, a.sold desc, a.created_at desc), '[]'::jsonb)
  from kept a
$function$;
