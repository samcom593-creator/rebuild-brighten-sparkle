-- Apply the team-only seat filter before pagination. Personal recordings keep their caller scope.
create or replace function public.call_recordings_list(p_view text default 'mine'::text, p_limit integer default 60, p_before timestamp with time zone default null::timestamp with time zone)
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
    and case
      when p_view = 'team' then me.owner
      when p_view like 'team:%' then me.owner and c.raw->>'source' = 'galaxy_dialer'
        and lower(c.agent_raw) = substring(p_view from 6)
      else c.agent_id = any (me.mine)
    end
  order by c.call_started_at desc nulls last
  limit least(greatest(coalesce(p_limit, 60), 1), 200)
$function$;

revoke all on function public.call_recordings_list(text, integer, timestamp with time zone) from public, anon;
grant execute on function public.call_recordings_list(text, integer, timestamp with time zone) to authenticated, service_role;
