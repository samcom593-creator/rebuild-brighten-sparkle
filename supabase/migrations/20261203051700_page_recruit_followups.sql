-- An open review can receive a callback number after its first notification.
-- Notify the owner of each changed high-intent reply, keeping one inbox case per thread.
create trigger page_open_recruit_followup
after update of detail,phone on public.owner_priority_items
for each row when (
  new.kind = 'recruit' and old.resolved_at is null and new.resolved_at is null
  and (new.detail is distinct from old.detail or new.phone is distinct from old.phone)
)
execute function galaxy_operations.page_owner_priority();
