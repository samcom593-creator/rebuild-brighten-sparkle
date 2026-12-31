-- A new login for one of three addresses was made admin on creation. One of them, on a domain that
-- ends 2027-01-10, had no login, and public sign-up functions create confirmed logins for a typed address.
-- Now: that address is gone, and the grant works only when the agency has no admin at all (recovery).
CREATE OR REPLACE FUNCTION public.auto_admin_for_sam()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF lower(NEW.email) IN ('sam.com593@gmail.com', 'info@kingofsales.net')
     AND NOT EXISTS (SELECT 1 FROM public.user_roles WHERE role = 'admin'::public.app_role) THEN
    BEGIN
      INSERT INTO public.user_roles(user_id, role)
      VALUES (NEW.id, 'admin'::public.app_role)
      ON CONFLICT DO NOTHING;

      INSERT INTO public.agents(user_id, status, license_status)
      SELECT NEW.id, 'active'::public.agent_status, 'licensed'::public.license_status
      WHERE NOT EXISTS (SELECT 1 FROM public.agents WHERE user_id = NEW.id);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.fn_record_auth_provision_failure(NEW.id, NEW.email, 'auto_admin_for_sam', SQLSTATE, SQLERRM);
    END;
  END IF;
  RETURN NEW;
END;
$function$;
