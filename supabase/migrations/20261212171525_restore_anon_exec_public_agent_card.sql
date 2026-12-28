-- Lands on main the grant another chat applied by hand at 2026-12-12 07:28Z (recorded as
-- 20261212072825 with no file on main, which failed every main deploy; that record was
-- removed 12-12 so the deploy could run). Public /agent/:userId recruiting card needs anon EXECUTE.
-- Idempotent.
GRANT EXECUTE ON FUNCTION public.get_public_agent_card(uuid) TO anon;
