-- Store only editorial copy. Verified production remains in the canonical report.
create table galaxy_operations.production_poster_headlines (
  kind text not null check (kind in ('edition', 'default')),
  day date not null check (isfinite(day)),
  headline text not null check (char_length(headline) between 1 and 60 and headline !~ '[[:cntrl:]]' and btrim(headline) <> ''),
  primary key (kind, day)
);
alter table galaxy_operations.production_poster_headlines enable row level security;
revoke all on galaxy_operations.production_poster_headlines from public, anon, authenticated;

create function galaxy_operations.production_poster_report(p_day date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with report as materialized (select galaxy_operations.production_spotlight(p_day) as v)
  select v || jsonb_build_object(
    'headline', coalesce((select headline from galaxy_operations.production_poster_headlines
      where (kind = 'edition' and day = p_day) or (kind = 'default' and day <= p_day)
      order by (kind = 'edition') desc, day desc limit 1), 'One Day Production'),
    'producers', coalesce((
      select jsonb_agg(p.item || jsonb_build_object('first_month',
        coalesce(p_day - h.hire_day between 0 and 29, false)) order by p.ord)
      from jsonb_array_elements(v->'producers') with ordinality p(item, ord)
      left join galaxy_operations.verified_agent_hire_dates h on h.agent_id = (p.item->>'id')::uuid
    ), '[]'::jsonb)
  ) from report;
$$;
revoke all on function galaxy_operations.production_poster_report(date) from public, anon, authenticated;
grant execute on function galaxy_operations.production_poster_report(date) to service_role;

create function public.award_poster_headline(p_day date)
returns text language sql stable security definer set search_path = '' as $$
  select headline from galaxy_operations.production_poster_headlines
  where kind = 'edition' and day = p_day and (public.is_active_agent_login()
    or public.api_is_admin_role() or public.has_role(auth.uid(), 'manager'));
$$;
revoke all on function public.award_poster_headline(date) from public, anon, authenticated;
grant execute on function public.award_poster_headline(date) to authenticated;

create function public.save_award_poster_headline(p_day date, p_headline text, p_future boolean, p_expected text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_title text := btrim(p_headline);
  v_previous text;
begin
  if public.is_sam() is not true then raise exception 'Only the owner can edit poster headlines' using errcode = '42501'; end if;
  if v_title is null or char_length(v_title) not between 1 and 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Enter a headline of 1 to 60 characters' using errcode = '22023';
  end if;
  if p_day is null or not isfinite(p_day) or p_day >= v_today or not exists (
    select 1 from storage.objects where bucket_id = 'galaxy-award-posters' and name = 'editions/' || to_char(p_day,'YYYY-MM-DD') || '.json'
  ) then raise exception 'Select an existing completed edition' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtext('production_poster_headlines'), p_day - date '2000-01-01');
  select headline into v_previous from galaxy_operations.production_poster_headlines where kind = 'edition' and day = p_day;
  if v_previous is distinct from p_expected and v_previous is distinct from v_title then
    raise exception 'The headline changed in another session' using errcode = '40001';
  end if;
  insert into galaxy_operations.production_poster_headlines values ('edition', p_day, v_title)
    on conflict (kind, day) do update set headline = excluded.headline;
  if p_future then
    insert into galaxy_operations.production_poster_headlines values ('default', v_today, v_title)
      on conflict (kind, day) do update set headline = excluded.headline;
  end if;
  return v_title;
end;
$$;
revoke all on function public.save_award_poster_headline(date,text,boolean,text) from public, anon, authenticated;
grant execute on function public.save_award_poster_headline(date,text,boolean,text) to authenticated;
