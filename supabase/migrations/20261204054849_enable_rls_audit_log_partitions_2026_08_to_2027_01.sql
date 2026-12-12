
-- WIB security fix: 6 audit_log partitions (2026_08..2027_01) had policies but RLS disabled,
-- leaving anon/authenticated full SELECT/INSERT/UPDATE/DELETE on 5mo of audit trail via PostgREST.
-- Enable RLS to restore parity with the already-protected 2026_02..2026_07 partitions.
ALTER TABLE public.audit_log_2026_08 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log_2026_09 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log_2026_10 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log_2026_11 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log_2026_12 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log_2027_01 ENABLE ROW LEVEL SECURITY;
