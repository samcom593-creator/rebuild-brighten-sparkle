-- A crash on a public page (/apply, /login) was refused with 401: the only insert rule on error_logs needs a
-- signed-in user, so nobody ever saw those reports. Saved page addresses could also hold sign-in tokens.
-- One trigger cleans every report before it is stored, including reports from tabs opened before this release.

-- Page address without its query or fragment. A long path piece with a digit in it (an invite or record id) becomes :id.
create or replace function galaxy_operations.error_page_url(p_url text) returns text
language sql immutable set search_path = '' as $$
  select left(regexp_replace(regexp_replace(p_url, '[?#].*$', ''), '/(?=[^/]*[0-9])[^/]{20,}', '/:id', 'g'), 500)
$$;

create or replace function galaxy_operations.clean_error_log() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.url := galaxy_operations.error_page_url(new.url);
  new.error_message := left(new.error_message, 2000);
  new.component_stack := left(new.component_stack, 4000);
  if auth.uid() is not null then
    new.user_id := auth.uid();
  elsif auth.role() = 'anon' then
    new.user_id := null;
    new.created_at := now();
    -- Anyone can reach this without signing in, so a flood stops at 100 reports in 10 minutes.
    if (select count(*) from public.error_logs e
         where e.user_id is null and e.created_at > now() - interval '10 minutes') >= 100 then
      return null;
    end if;
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.error_page_url(text), galaxy_operations.clean_error_log() from public, anon, authenticated;

drop trigger if exists clean_error_log on public.error_logs;
create trigger clean_error_log before insert on public.error_logs
  for each row execute function galaxy_operations.clean_error_log();

drop policy if exists "Signed-out visitors can report a crash" on public.error_logs;
create policy "Signed-out visitors can report a crash" on public.error_logs
  for insert to anon with check (user_id is null);

-- Take the tokens out of the reports already saved.
update public.error_logs set url = galaxy_operations.error_page_url(url)
 where url is distinct from galaxy_operations.error_page_url(url);
