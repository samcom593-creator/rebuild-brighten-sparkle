-- Sam 2026-12-10: a seat Sam set to policyholders only (Jontay) has no per-state line, so the live smart pool
-- skipped it and the page said "coming soon". A seat with owner-set states now goes to GXPOOL too.
CREATE OR REPLACE FUNCTION public.galaxy_my_dialer_session()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  r public.dialer_agent_logins%rowtype;
  v_camps text[];
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select l.* into r from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_on_pilot'); end if;
  v_camps := r.campaigns;
  if (select p.live from public.dialer_pool p where p.id = 1)
     and (r.states_by_owner is not null
          or exists (select 1 from unnest(r.campaigns) c where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST')) then
    v_camps := array['GXPOOL'] || (case when 'GXTEST' = any (r.campaigns) then array['GXTEST'] else '{}'::text[] end);
  end if;
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(v_camps));
end $function$;
