-- Filter the authorized archive before paging. The legacy RPC below retains its
-- transcript response; the browser fetches transcripts only for opened calls.
create or replace function public.search_call_recordings(
  p_view text default 'mine', p_limit integer default 60,
  p_before timestamptz default null, p_before_id uuid default null,
  p_from date default null, p_through date default null,
  p_min_seconds integer default null, p_max_seconds integer default null,
  p_search text default null, p_call_id uuid default null,
  p_include_transcript boolean default false, p_include_pending boolean default true
)
returns table(call_id uuid, call_started_at timestamptz, agent_id uuid, agent_name text,
  dialer_login text, source text, campaign_name text, disposition text, duration_seconds integer,
  lead_first_name text, transcript jsonb, numbers_hidden boolean, lead_last_name text, lead_phone10 text, audio_published boolean)
language sql stable security definer set search_path = public
as $$
  with me as materialized (
    select (public.is_sam() or public.is_owner()) as owner,
      public.can_review_team_recordings() as team_access,
      array(select g.id from public.agents g where g.user_id = auth.uid())
        || array(select x from public.my_additional_readymode_agent_ids() x) as mine
  ), page as materialized (
    select c.id, c.call_started_at, c.agent_id, coalesce(nullif(btrim(ag.display_name), ''), c.agent_raw) as agent_name,
      c.agent_raw, case when c.raw->>'source' = 'galaxy_dialer' then 'galaxy_dialer' else 'readymode' end as source,
      c.campaign_name, c.disposition, length.seconds, c.lead_first_name, c.lead_last_name, visible.phone, me.owner, a.call_id is not null as published
    from public.readymode_dialer_calls c
    left join public.readymode_call_audio a on a.call_id = c.id
    left join public.agents ag on ag.id = c.agent_id
    cross join me
    cross join lateral (select coalesce(a.duration_seconds, c.duration_seconds) as seconds) length
    cross join lateral (select coalesce(nullif(c.lead_phone10, ''), right(regexp_replace(coalesce(c.lead_phone, ''), '\D', '', 'g'), 10)) as phone) p
    cross join lateral (select case when (me.owner or coalesce(p_view, 'mine') not like 'team%')
      and char_length(p.phone) = 10 and coalesce(c.disposition, '') !~* '^(dnc|do not call)'
      and not exists (select 1 from public.lead_contact_dnc d where d.phone10 = p.phone)
      then p.phone end as phone) visible
    where auth.uid() is not null
      and (a.call_id is not null or (p_include_pending and c.raw->>'source' = 'galaxy_dialer'
        and nullif(c.raw->>'recording_id', '') is not null and c.external_call_id like 'galaxy-dialer:%'))
      and case when p_view = 'team' then me.team_access
        when p_view like 'team:%' then me.team_access and c.raw->>'source' = 'galaxy_dialer'
          and lower(c.agent_raw) = substring(p_view from 6)
        else c.agent_id = any(me.mine) end
      and (p_call_id is null or c.id = p_call_id)
      and (p_from is null or c.call_started_at >= (p_from::timestamp at time zone 'America/Phoenix'))
      and (p_through is null or c.call_started_at < ((p_through + 1)::timestamp at time zone 'America/Phoenix'))
      and (p_min_seconds is null or length.seconds >= p_min_seconds)
      and (p_max_seconds is null or length.seconds <= p_max_seconds)
      and (nullif(btrim(p_search), '') is null
        or strpos(lower(concat_ws(' ', ag.display_name, c.agent_raw, c.lead_first_name, c.lead_last_name, c.campaign_name, c.disposition)), lower(btrim(p_search))) > 0
        or (char_length(regexp_replace(p_search, '\D', '', 'g')) >= 4 and strpos(visible.phone, regexp_replace(p_search, '\D', '', 'g')) > 0))
      and case when p_before_id is null then p_before is null or c.call_started_at < p_before
        when p_before is null then c.call_started_at is null and c.id < p_before_id
        else c.call_started_at is null or (c.call_started_at, c.id) < (p_before, p_before_id) end
    order by c.call_started_at desc nulls last, c.id desc
    limit least(greatest(coalesce(p_limit,60),1),200)
  )
  select p.id,p.call_started_at,p.agent_id,p.agent_name,p.agent_raw,p.source,p.campaign_name,p.disposition,
    p.seconds,p.lead_first_name,
    case when not p_include_transcript or (p_include_pending and t.call_id is null) then null when p.owner then coalesce(t.segments,'[]'::jsonb)
      else (select coalesce(jsonb_agg(case when jsonb_typeof(s)='object' and s ? 'text' then
        jsonb_set(s, '{text}', to_jsonb(regexp_replace(regexp_replace(s->>'text', '\d', '#', 'g'),
          '\m(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\M',
          '#','gi'))) else s end order by ord),'[]'::jsonb)
        from jsonb_array_elements(case when jsonb_typeof(t.segments)='array' then t.segments else '[]'::jsonb end) with ordinality e(s,ord)) end,
    not p.owner,p.lead_last_name,p.phone,p.published
  from page p
  left join lateral (select tr.call_id,tr.segments from public.readymode_call_transcripts tr
    where p_include_transcript and tr.call_id=p.id order by tr.transcribed_at desc limit 1) t on true
  order by p.call_started_at desc nulls last,p.id desc
$$;

revoke all on function public.search_call_recordings(text,integer,timestamptz,uuid,date,date,integer,integer,text,uuid,boolean,boolean) from public, anon;
grant execute on function public.search_call_recordings(text,integer,timestamptz,uuid,date,date,integer,integer,text,uuid,boolean,boolean) to authenticated, service_role;

create or replace function public.call_recordings_list(p_view text default 'mine', p_limit integer default 60, p_before timestamptz default null)
returns table(call_id uuid, call_started_at timestamptz, agent_id uuid, agent_name text, dialer_login text, source text, campaign_name text, disposition text, duration_seconds integer, lead_first_name text, transcript jsonb, numbers_hidden boolean, lead_last_name text, lead_phone10 text)
language sql stable security invoker set search_path = public
as $$
  select r.call_id, r.call_started_at, r.agent_id, r.agent_name, r.dialer_login, r.source,
    r.campaign_name, r.disposition, r.duration_seconds, r.lead_first_name, r.transcript,
    r.numbers_hidden, r.lead_last_name, r.lead_phone10
  from public.search_call_recordings(p_view => p_view, p_limit => p_limit, p_before => p_before,
    p_include_transcript => true, p_include_pending => false) r;
$$;
