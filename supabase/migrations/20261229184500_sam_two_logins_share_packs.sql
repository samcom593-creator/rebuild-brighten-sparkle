-- Sam's two logins hold the same lead packs (2026-12-29, "bro why can't I see my leads").
--
-- Sam works signed in as info@ (811fc5f4: the admin login, the only one Lead Manager opens for). His
-- agent row there is a merged duplicate of the main login (71826bba: is_sam()), so Lead Manager lists one
-- "Samuel James" = the main login. At 10:12 Phoenix he pulled Senior Life policyholders for himself; the
-- pack went to the main login and info@ showed 0 leads.
--
-- Every grant to the main login is now mirrored to info@ (and revoked with it). The two lead guards make
-- one narrow exception: a grant to info@ for a pack the main login already holds. Nothing else changes:
-- agents still cannot grant themselves leads, and no other duplicate login can receive a pack.

create or replace function galaxy_operations.is_sam_login_mirror(p_bundle uuid, p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $f$
  select p_user = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
     and exists (select 1 from public.lead_bundle_grants g
                  where g.bundle_id = p_bundle and g.user_id = '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid
                    and g.revoked_at is null)
$f$;
revoke all on function galaxy_operations.is_sam_login_mirror(uuid, uuid) from public, anon, authenticated;

create or replace function galaxy_operations.block_self_lead_grant()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if auth.uid() is not null and new.user_id = auth.uid() and new.revoked_at is null and not public.is_sam()
     and not galaxy_operations.is_sam_login_mirror(new.bundle_id, new.user_id)
     and (tg_op = 'INSERT' or old.user_id is distinct from new.user_id or old.revoked_at is not null) then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  return new;
end $function$;

create or replace function galaxy_operations.guard_lead_drop_recipient()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.revoked_at is not null then return new; end if;
  if tg_op='UPDATE' and old.revoked_at is null and old.user_id=new.user_id and old.bundle_id=new.bundle_id then return new; end if;
  if galaxy_operations.is_sam_login_mirror(new.bundle_id, new.user_id) then return new; end if;
  if exists(select 1 from public.lead_bundles b where b.id=new.bundle_id and b.format='client_leads')
    and not galaxy_operations.lead_recipient_available(new.user_id) then
    raise exception 'This agent is no longer eligible for new leads. Choose an active agent.' using errcode='22023';
  end if;
  return new;
end $function$;

create or replace function galaxy_operations.mirror_sam_login_grant()
returns trigger language plpgsql security definer set search_path to '' as $f$
begin
  if new.user_id <> '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid then return null; end if;
  begin
    if new.revoked_at is null then
      insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
      select new.bundle_id, '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid, new.granted_by, 'Same pack on Sam''s info@ login'
       where not exists (select 1 from public.lead_bundle_grants g where g.bundle_id = new.bundle_id
                           and g.user_id = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid and g.revoked_at is null);
    elsif tg_op = 'UPDATE' and old.revoked_at is null then
      update public.lead_bundle_grants set revoked_at = new.revoked_at, revoked_by = new.revoked_by
       where bundle_id = new.bundle_id and user_id = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid and revoked_at is null;
    end if;
  exception when others then
    return null;   -- the main login's own grant always stands
  end;
  return null;
end $f$;
revoke all on function galaxy_operations.mirror_sam_login_grant() from public, anon, authenticated;

drop trigger if exists trg_mirror_sam_login_grant on public.lead_bundle_grants;
create trigger trg_mirror_sam_login_grant after insert or update of revoked_at on public.lead_bundle_grants
  for each row execute function galaxy_operations.mirror_sam_login_grant();

-- packs the main login holds today, mirrored once
insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note)
select g.bundle_id, '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid, g.granted_by, 'Same pack on Sam''s info@ login'
  from public.lead_bundle_grants g join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
 where g.user_id = '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid and g.revoked_at is null
   and not exists (select 1 from public.lead_bundle_grants m where m.bundle_id = g.bundle_id
                     and m.user_id = '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid and m.revoked_at is null);
