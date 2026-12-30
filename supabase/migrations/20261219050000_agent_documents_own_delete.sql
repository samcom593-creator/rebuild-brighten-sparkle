-- Agents can remove a document they uploaded while it is still awaiting review.
--
-- The "My documents" card on the producer profile has offered a Remove button
-- since 2026-08-31, but the table only granted INSERT/SELECT/UPDATE to
-- authenticated and the only DELETE path was the owner policy. Every agent
-- press surfaced the raw Postgres error ("permission denied for table
-- agent_documents") — function_errors shows an agent hitting it three times on
-- 2026-12-17. The storage bucket had the same hole: no DELETE policy for the
-- agent's own folder, so the row delete that follows would have orphaned the
-- file (the client ignores the storage error).
--
-- Rule: an agent may delete their own row only while status = 'submitted',
-- the same gate agent_documents_own_update already uses. Once Sam or a
-- manager has reviewed it (approved/rejected) the record stays.
-- Idempotent: safe to re-run.

grant delete on table public.agent_documents to authenticated;

drop policy if exists agent_documents_own_delete on public.agent_documents;
create policy agent_documents_own_delete on public.agent_documents for delete to authenticated
  using (
    agent_id in (select a.id from public.agents a where a.user_id = (select auth.uid()))
    and status = 'submitted'
  );

-- Storage: the object path is <agent_id>/<file>; the first folder segment is
-- the permission, exactly as the own_write / own_read policies already treat it.
drop policy if exists agent_documents_storage_own_delete on storage.objects;
create policy agent_documents_storage_own_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'agent-documents'
    and (storage.foldername(name))[1] in (
      select a.id::text from public.agents a where a.user_id = (select auth.uid())
    )
  );
