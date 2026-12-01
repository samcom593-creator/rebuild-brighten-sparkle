-- Poster copy is an agency publishing control used by both of Sam's owner logins.
create function public.can_edit_award_poster()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.uid() in (
    '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,
    '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
  ), false) and public.is_owner() and exists (
    select 1 from auth.sessions s
    where s.user_id = auth.uid() and s.id::text = auth.jwt()->>'session_id'
  );
$$;
revoke all on function public.can_edit_award_poster() from public, anon, authenticated;
grant execute on function public.can_edit_award_poster() to authenticated;

create or replace function public.save_award_poster_headline(p_day date, p_headline text, p_future boolean, p_expected text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_title text := btrim(p_headline);
  v_previous text;
begin
  if public.can_edit_award_poster() is not true then raise exception 'Only the owner can edit poster headlines' using errcode = '42501'; end if;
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
