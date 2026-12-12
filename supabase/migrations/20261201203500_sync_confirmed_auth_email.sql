-- The identity provider writes auth.users.email only after confirmation.
-- Keep portal contacts and sign-in links on that same address.
CREATE OR REPLACE FUNCTION public.sync_profile_auth_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles
  SET email = NEW.email
  WHERE user_id = NEW.id AND email IS DISTINCT FROM NEW.email;
  -- Existing portal login links sent to the previous inbox end with the email change.
  UPDATE public.magic_login_tokens AS token
  SET expires_at = statement_timestamp() - interval '1 second'
  FROM public.agents AS agent
  WHERE token.agent_id = agent.id
    AND agent.user_id = NEW.id
    AND lower(token.email) = lower(OLD.email)
    AND token.expires_at >= statement_timestamp();

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_auth_email() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_profile_auth_email ON auth.users;
CREATE TRIGGER sync_profile_auth_email
AFTER UPDATE OF email ON auth.users
FOR EACH ROW
WHEN (NEW.email IS NOT NULL AND OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION public.sync_profile_auth_email();
