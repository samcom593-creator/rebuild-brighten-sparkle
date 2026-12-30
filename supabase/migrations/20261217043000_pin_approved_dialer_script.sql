-- The signed-in script is private. The owner-supplied text is bound as a session
-- parameter by the operator and never stored in this public repository.
-- Replay is a no-op on databases without the private source. No read grants change.
do $pin$
declare
  approved text := convert_from(decode(nullif(current_setting('galaxy.approved_dialer_script_b64', true), ''), 'base64'), 'UTF8');
begin
  if approved is not null then
    if encode(sha256(convert_to(approved,'UTF8')),'hex') <> '24f0903787927c1c1dffb6fb9cfbe4e48340717c610ad4357c570d451460139f' then
      raise exception 'Unexpected dialer script revision';
    end if;
    update public.sales_scripts set body=approved, updated_at=now(),
      tags=array_append(array_remove(coalesce(tags,'{}'::text[]),'dialer-verbatim'),'dialer-verbatim'),
      sort_order=0
    where id='31e1a74f-a55b-425a-a3e5-562c7a7bda01' and category='inbound' and is_active
      and md5(body) in ('108f287ac2690718aa67527c3063610a','f8d41232e7f072244acc88682a581e35');
    if not found then raise exception 'The dialer script changed. Preserve the current revision.'; end if;
  end if;
end $pin$;

-- Protect just the approved primary script against accidental edits. An intentional
-- replacement requires a new approved revision. Other scripts stay editable.
create or replace function public.guard_approved_dialer_script() returns trigger
language plpgsql set search_path='' as $guard$
begin
  if old.id='31e1a74f-a55b-425a-a3e5-562c7a7bda01' and 'dialer-verbatim'=any(old.tags) then
    if tg_op='DELETE' or new.body is distinct from old.body or new.id is distinct from old.id
        or new.category is distinct from old.category or new.is_active is distinct from old.is_active
        or new.sort_order is distinct from old.sort_order or not coalesce('dialer-verbatim'=any(new.tags),false) then
      raise exception 'This dialer script is pinned to the approved document.';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $guard$;
revoke all on function public.guard_approved_dialer_script() from public,anon,authenticated;
drop trigger if exists guard_approved_dialer_script on public.sales_scripts;
create trigger guard_approved_dialer_script before update or delete on public.sales_scripts
for each row execute function public.guard_approved_dialer_script();
