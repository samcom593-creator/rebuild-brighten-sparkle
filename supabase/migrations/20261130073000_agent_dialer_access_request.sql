create or replace function public.apex_request_dialer_access()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_request uuid;
  v_agent uuid;
begin
  select a.id into v_agent
  from public.agents a
  where a.user_id = v_user and a.status::text = 'active'
    and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
    and not public.fn_agent_is_suspended(a.id)
  order by (a.canonical_agent_id is null) desc, a.created_at
  limit 1;
  if v_agent is null then
    raise exception 'An active agent account is required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 91));
  select sr.id into v_request
    from public.support_requests sr
   where sr.created_by = v_user and sr.category = 'readymode' and sr.subject = 'Get a Dialer'
     and sr.status not in ('resolved', 'closed')
   order by sr.created_at desc limit 1;
  if v_request is not null then
    return jsonb_build_object('request_id', v_request, 'already_open', true);
  end if;

  v_request := public.apex_submit_support_request(
    'readymode', 'Get a Dialer', 'Agent requested ReadyMode dialer access from My Leads.', 'normal'
  );

  insert into public.bot_alerts (source, event_type, severity, subject, body, action_link, channels)
  values (
    'agent_support', 'dialer_access_requested', 'critical',
    'New ReadyMode dialer request',
    'An agent requested dialer access. Review and respond in Galaxy Support Desk.',
    'https://galaxyfinancial.org/dashboard/help?tab=desk',
    array['email']
  );
  return jsonb_build_object('request_id', v_request, 'already_open', false);
end
$$;

revoke all on function public.apex_request_dialer_access() from public, anon, authenticated;
grant execute on function public.apex_request_dialer_access() to authenticated;
