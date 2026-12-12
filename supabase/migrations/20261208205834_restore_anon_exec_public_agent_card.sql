-- WIB 2026-12-08: a dialer-lock migration in the 17:00-17:07Z window collaterally
-- revoked anon EXECUTE on public.get_public_agent_card(uuid), killing the public
-- /agent/:userId recruiting card (the most-shared recruiting URL) for every anonymous
-- prospect + Googlebot (anon RPC -> 401 / 42501 permission denied).
-- This function is DELIBERATE and card-safe (PR#250): SECURITY DEFINER, fixed
-- search_path, returns one non-deactivated producer's own public calling-card fields
-- (name/photo/bio/city/state + the agent's own recruiting contact CTAs). It is recorded
-- in scripts/data/anon-definer-rpcs-allowlist.json and whitelisted by the definer-RPC
-- anon-exposure guard. Restore the intended grant. Idempotent.
GRANT EXECUTE ON FUNCTION public.get_public_agent_card(uuid) TO anon;
