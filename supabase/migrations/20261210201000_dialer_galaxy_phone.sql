-- Galaxy phone (Sam, 2026-12-10: "how does the dialer not have a mute button"). The dialer's own phone runs inside its
-- agent page, a page our site cannot reach, so nothing on the call screen could mute it. A seat on the Galaxy phone
-- instead rings into the site's own page: the call screen mutes it, shows the mic level and can ring it again.
-- The Mac's minute job (floor-snapshot.py) switches the seat's dialer phone to match and only then marks it live, so
-- the site and the dialer never both answer for one seat.

alter table public.dialer_agent_logins
  add column if not exists phone_ext text,
  add column if not exists phone_secret text,
  add column if not exists galaxy_phone_wanted boolean not null default false,
  add column if not exists galaxy_phone_live boolean not null default false,
  add column if not exists galaxy_phone_failed_at timestamptz,
  add column if not exists galaxy_phone_fail_reason text;

comment on column public.dialer_agent_logins.phone_ext is 'The seat''s dialer phone extension. Written by the Mac from its seat records.';
comment on column public.dialer_agent_logins.phone_secret is 'The seat''s phone sign-in. Only the seat''s own agent receives it, through galaxy_my_dialer_session(), the same as the dialer''s own phone page already hands it to that agent''s browser.';
comment on column public.dialer_agent_logins.galaxy_phone_wanted is 'Put this seat on the Galaxy phone (in-site phone with a real mute).';
comment on column public.dialer_agent_logins.galaxy_phone_live is 'The dialer phone is switched to match: set only by the Mac after the dialer confirms the switch.';
comment on column public.dialer_agent_logins.galaxy_phone_failed_at is 'The site reported the Galaxy phone would not connect for this seat; the Mac puts the seat back on the dialer''s own phone.';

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
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(v_camps),
    'phone', case when r.galaxy_phone_live and coalesce(r.phone_ext, '') <> '' and coalesce(r.phone_secret, '') <> ''
                  then jsonb_build_object('ext', r.phone_ext, 'secret', r.phone_secret) end);
end $function$;

-- The site could not get the Galaxy phone to connect for this agent: the Mac puts the seat back on the dialer's own
-- phone within a minute. Only the agent's own seat, and only while it is on the Galaxy phone.
CREATE OR REPLACE FUNCTION public.galaxy_dialer_phone_failed(p_reason text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  n int;
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  update public.dialer_agent_logins l
     set galaxy_phone_failed_at = now(), galaxy_phone_fail_reason = left(coalesce(p_reason, ''), 120), updated_at = now()
   where l.user_id = uid and l.active and l.galaxy_phone_live and l.galaxy_phone_failed_at is null;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'switched', n > 0);
end $function$;

revoke all on function public.galaxy_dialer_phone_failed(text) from public, anon;
grant execute on function public.galaxy_dialer_phone_failed(text) to authenticated;
revoke all on function public.galaxy_my_dialer_session() from public, anon;
grant execute on function public.galaxy_my_dialer_session() to authenticated;

comment on function public.galaxy_dialer_phone_failed(text) is 'An agent''s Galaxy phone would not connect: mark the seat so the Mac returns it to the dialer''s own phone.';
