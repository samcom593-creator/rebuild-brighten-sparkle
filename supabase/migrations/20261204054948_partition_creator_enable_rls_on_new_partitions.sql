
-- Root-cause fix: ensure_next_month_partitions() created partitions but never
-- enabled RLS. PG does not inherit RLS to new partitions, so every monthly
-- partition since the last manual enable was born anon-readable/writable.
-- Add ENABLE ROW LEVEL SECURITY to both create paths. Fails closed.
CREATE OR REPLACE FUNCTION public.ensure_next_month_partitions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  parents text[] := array['audit_log', 'analytics_events'];
  parent text;
  default_name text;
  part_name text;
  horizon date := date_trunc('month', now() + interval '2 months')::date;
  m_start date;
  m_end date;
  earliest date;
  stranded bigint;
  actions jsonb := '[]'::jsonb;
begin
  foreach parent in array parents loop
    default_name := parent || '_default';

    -- Start from the oldest month still stranded in DEFAULT, not from a fixed
    -- offset. This is what makes the function able to repair its own absence.
    execute format('select date_trunc(''month'', min(created_at))::date from public.%I', default_name)
      into earliest;

    m_start := least(
      coalesce(earliest, date_trunc('month', now())::date), -- utc-day-allow:physical partition boundaries use UTC calendar months
      date_trunc('month', now())::date -- utc-day-allow:physical partition boundaries use UTC calendar months
    );

    while m_start <= horizon loop
      m_end := (m_start + interval '1 month')::date;
      part_name := parent || '_' || to_char(m_start, 'YYYY_MM');

      if to_regclass('public.' || quote_ident(part_name)) is null then
        execute format(
          'select count(*) from public.%I where created_at >= %L and created_at < %L',
          default_name, m_start, m_end
        ) into stranded;

        if stranded = 0 then
          -- Nothing in default for this range: plain create, no lock, no scan.
          execute format(
            'create table public.%I partition of public.%I for values from (%L) to (%L)',
            part_name, parent, m_start, m_end
          );
          actions := actions || jsonb_build_object(
            'partition', part_name, 'action', 'created', 'rows_moved', 0);
        else
          -- SHARE ROW EXCLUSIVE conflicts with ROW EXCLUSIVE, so concurrent
          -- INSERTs block for the duration. Without it a row arriving between
          -- the DELETE and the ATTACH lands in default and the ATTACH fails
          -- with 23514 -- the same error this whole path exists to avoid.
          execute format('lock table public.%I in share row exclusive mode', parent);
          execute format(
            'create table public.%I (like public.%I including defaults including constraints)',
            part_name, parent);
          execute format(
            'with moved as (delete from public.%I where created_at >= %L and created_at < %L returning *) '
            || 'insert into public.%I select * from moved',
            default_name, m_start, m_end, part_name);
          execute format(
            'alter table public.%I attach partition public.%I for values from (%L) to (%L)',
            parent, part_name, m_start, m_end);
          actions := actions || jsonb_build_object(
            'partition', part_name, 'action', 'drained_and_attached', 'rows_moved', stranded);
        end if;

        -- RLS is NOT inherited by new partitions. Enable it on every partition
        -- this function mints so no partition is ever born anon-readable again.
        -- (Was the hole: audit_log_2026_08..2027_01 shipped RLS-disabled.)
        execute format('alter table public.%I enable row level security', part_name);
      end if;

      m_start := m_end;
    end loop;
  end loop;

  -- Returns receipts instead of void. A void maintenance function that never
  -- ran is indistinguishable from one that ran and had nothing to do, which is
  -- exactly how this went unnoticed from April to August.
  return jsonb_build_object('ran_at', now(), 'horizon', horizon, 'actions', actions);
end
$function$
