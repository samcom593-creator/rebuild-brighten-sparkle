-- My Team and Bring back call this helper through scoped SECURITY DEFINER
-- functions. Keep the unscoped helper off the browser RPC surface.
revoke all on function public.fn_agent_ethos_evidence(uuid) from public, anon, authenticated;
grant execute on function public.fn_agent_ethos_evidence(uuid) to service_role;

do $$
begin
  if has_function_privilege('authenticated', 'public.fn_agent_ethos_evidence(uuid)', 'execute')
     or has_function_privilege('anon', 'public.fn_agent_ethos_evidence(uuid)', 'execute') then
    raise exception 'Ethos evidence must only be callable by trusted server roles';
  end if;
end;
$$;
