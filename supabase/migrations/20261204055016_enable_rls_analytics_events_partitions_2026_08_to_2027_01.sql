
-- Same partition-creator bug as audit_log: these 6 analytics_events partitions
-- shipped RLS-disabled. No anon grants exist so not externally reachable, but
-- restore parity with 2026_02..2026_07 + satisfy linter + defense-in-depth.
ALTER TABLE public.analytics_events_2026_08 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_events_2026_09 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_events_2026_10 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_events_2026_11 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_events_2026_12 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics_events_2027_01 ENABLE ROW LEVEL SECURITY;
