create table if not exists public.system_health_restart_requests (
  job_name text not null,
  scheduled_at timestamptz not null,
  requested_at timestamptz not null default now(),
  state text not null default 'restart-requested'
    check (state in ('restart-requested', 'failed', 'recovered')),
  detail text,
  primary key (job_name, scheduled_at)
);

alter table public.system_health_restart_requests enable row level security;
revoke all on public.system_health_restart_requests from public, anon, authenticated;
grant select, insert, update on public.system_health_restart_requests to service_role;
