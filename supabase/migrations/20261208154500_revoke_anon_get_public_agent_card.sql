-- 2026-12-08: get_public_agent_card(uuid) returned email and phone for any agent to anon (SECURITY DEFINER, no role
-- check, no caller in src/). Applied live the same morning; the anon-definer ratchet caught it on commit.
revoke execute on function public.get_public_agent_card(uuid) from public, anon;
