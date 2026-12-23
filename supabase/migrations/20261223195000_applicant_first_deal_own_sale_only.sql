-- applications.first_deal_at said "first deal" for people who had only applied.
-- auto_set_first_deal (April) ran on every daily_production insert and stamped EVERY applicant assigned to
-- the agent who sold, not the applicant who became that agent. On 2026-12-23: 993 stamped, 818 of them not
-- licensed, 3 whose own agent record has a deal. Readers counted those people as contracted (recruiting
-- leaderboard, Builders) and showed them as "Producing" on the applicants pipeline.

-- 1. Stamp only the application the selling agent came from.
create or replace function public.auto_set_first_deal()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.aop > 0 then
    update public.applications a
       set first_deal_at = now()
      from public.agents g
     where g.id = new.agent_id
       and a.id = g.source_application_id
       and a.first_deal_at is null;
  end if;
  return new;
end;
$function$;

-- 2. Keep the old values. Restore: update applications a set first_deal_at = b.first_deal_at
--    from backup_applications_first_deal_20261223 b where b.application_id = a.id;
create table if not exists public.backup_applications_first_deal_20261223 (
  application_id uuid primary key,
  first_deal_at timestamptz not null,
  saved_at timestamptz not null default now()
);
alter table public.backup_applications_first_deal_20261223 enable row level security;
revoke all on public.backup_applications_first_deal_20261223 from public, anon, authenticated;

insert into public.backup_applications_first_deal_20261223 (application_id, first_deal_at)
select id, first_deal_at from public.applications where first_deal_at is not null
on conflict (application_id) do nothing;

-- 3. Set the column from the applicant's own agent record, or clear it. Two triggers are off for this one
--    statement: it must not bump updated_at (that would reset "no movement in 10 days") or start ~990 stage
--    recomputes. They are named, not "trigger user", so a trigger someone turned off stays off.
alter table public.applications disable trigger update_applications_updated_at;
alter table public.applications disable trigger trg_next_step_applications_update;

update public.applications a
   set first_deal_at = (select min(g.first_deal_at) from public.agents g where g.source_application_id = a.id)
 where a.first_deal_at is not null;

alter table public.applications enable trigger update_applications_updated_at;
alter table public.applications enable trigger trg_next_step_applications_update;
