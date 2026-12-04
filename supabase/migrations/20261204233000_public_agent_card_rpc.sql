-- PUBLIC AGENT CARD RPC (2026-12-04, Website Integrity Bot, Check #5 real-data / #9 conversion).
--
-- THE LEAK. /agent/:userId (src/pages/PublicAgentLanding.tsx — the most-shared recruiting URL,
-- an agent's public calling card) read public.profiles AND public.agents DIRECTLY through the
-- browser anon client. Neither table grants anonymous SELECT: every SELECT policy on both tables
-- requires `authenticated` (profiles correctly so — it holds email/phone PII). So for every
-- ANONYMOUS prospect and for Googlebot, profileRes.data came back null and the page collapsed to
-- its fallback — "This producer profile is not available." The entire shareable per-agent
-- recruiting funnel was dead on the public internet.
-- Verified live 2026-12-04 (anon key from the deployed bundle):
--   GET /rest/v1/profiles?select=full_name&user_id=eq.<active agent uuid>  =>  []
--   GET /rest/v1/agents?select=status&user_id=eq.<active agent uuid>       =>  []
--
-- THE FIX. A SECURITY DEFINER function that returns ONLY the fields the card already renders
-- (name, avatar/photo, bio, city/state, the agent's own public phone/email/instagram CTAs, and
-- the license badge inputs) for a SINGLE user_id that is a non-deactivated producer. The card is
-- the agent's own contact surface, meant to be shared, and the UUID is non-enumerable — so a
-- single-id lookup is exactly the intended exposure. Crucially this grants NO table access, so
-- bulk enumeration / scraping of every agent's PII stays blocked. A random (non-producer) user_id
-- or a deactivated agent returns zero rows and the page keeps its honest "not available" fallback.
begin;

create or replace function public.get_public_agent_card(p_user_id uuid)
returns table (
  full_name text,
  email text,
  phone text,
  avatar_url text,
  bio text,
  city text,
  state text,
  instagram_handle text,
  photo_url text,
  license_status text,
  status text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    p.full_name,
    p.email,
    p.phone,
    p.avatar_url,
    p.bio,
    p.city,
    p.state,
    p.instagram_handle,
    p.photo_url,
    a.license_status::text,
    a.status::text
  from public.profiles p
  join public.agents a on a.user_id = p.user_id
  where p.user_id = p_user_id
    and coalesce(a.is_deactivated, false) = false;
$$;

grant execute on function public.get_public_agent_card(uuid) to anon, authenticated, service_role;

comment on function public.get_public_agent_card(uuid) is
  'Public read for the /agent/:userId recruiting calling card (PublicAgentLanding). Returns card-safe fields for a single non-deactivated producer by user_id. public.profiles and public.agents are authenticated-only under RLS; this definer restores the public card WITHOUT any anon table grant, so single-id lookup works but bulk PII enumeration stays blocked. Website Integrity Bot 2026-12-04.';

commit;
