-- Playback availability follows the already-authorized private path.
-- The personal list never returns phone numbers, customer names or URLs.
create function public.my_readymode_recordings(p_published_only boolean default false)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with mine as materialized (
    select a.id from public.agents a
    left join public.agents canonical on canonical.id=a.canonical_agent_id
    where coalesce(canonical.user_id,a.user_id)=auth.uid()
      and public.is_active_agent_login()
  ), published as (
    select a.call_id
    from public.readymode_call_audio a
    join public.readymode_dialer_calls c on c.id=a.call_id
    join mine on mine.id=c.agent_id
    join storage.objects o on o.bucket_id='readymode-audio' and o.name=a.redacted_path
    where c.agent_id in (select id from public.agents where user_id=auth.uid())
       or c.agent_id in (select d.agent_id from public.my_downline_agent_ids() d)
       or public.can_view_sold_calls()
  ), selected as (
    select c.id as call_id,c.call_started_at,c.disposition,
      coalesce(e.recording_seconds,c.duration_seconds) as duration_seconds,
      p.call_id is not null as ready_in_galaxy,
      nullif(btrim(c.recording_url),'') is not null as ready_in_readymode
    from public.readymode_dialer_calls c
    join mine on mine.id=c.agent_id
    left join public.readymode_call_campaign_evidence e on e.call_id=c.id
    left join published p on p.call_id=c.id
    where c.call_started_at is not null and (p_published_only is not true or p.call_id is not null)
    order by c.call_started_at desc,c.id
    limit 60
  )
  select jsonb_build_object('linked',exists(select from mine),'calls',coalesce(
    (select jsonb_agg(to_jsonb(s) order by s.call_started_at desc,s.call_id) from selected s),'[]'::jsonb));
$$;
revoke all on function public.my_readymode_recordings(boolean) from public, anon, authenticated;
grant execute on function public.my_readymode_recordings(boolean) to authenticated;
