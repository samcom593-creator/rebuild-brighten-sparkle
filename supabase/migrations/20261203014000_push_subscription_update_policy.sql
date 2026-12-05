-- The browser saves a push subscription with an upsert on (user_id, endpoint).
-- When the row already exists the upsert becomes an UPDATE, and this table had
-- insert, select and delete policies for the owner but no UPDATE policy, so
-- every re-save failed with a row-level security error.
drop policy if exists "Users can update own push subscriptions" on public.push_subscriptions;
create policy "Users can update own push subscriptions" on public.push_subscriptions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
