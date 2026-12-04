create table if not exists public.pos_owner_field_report (
  singleton boolean primary key default true check (singleton),
  refreshed_at timestamptz not null,
  report jsonb not null check (jsonb_typeof(report)='object')
);
alter table public.pos_owner_field_report enable row level security;
revoke all on public.pos_owner_field_report from public, anon, authenticated;

create or replace function public.pos_owner_report()
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('refreshed_at', refreshed_at, 'data', report)
  from public.pos_owner_field_report
  where public.has_role(auth.uid(),'admin'::public.app_role);
$$;
revoke all on function public.pos_owner_report() from public, anon;
grant execute on function public.pos_owner_report() to authenticated;
