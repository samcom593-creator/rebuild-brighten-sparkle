-- Mortgage leads get their own dialer lines (GX<ST>MTG), so the owner can hand them out like any other lead type.
-- Sam, 2026-12-10: "i dont see mortgage leads as a option on the dialer yet".
-- The seat editor (galaxy_owner_dialer_seat_states) rejects any option this check does not know, so MTG is added here.
create or replace function public.galaxy_dialer_option_ok(p_code text)
returns boolean language sql immutable set search_path to '' as $$
  select p_code ~ '^(VET|FEX|GEN|BEN|MTG)[A-D]?$' or p_code = 'POL'
$$;
