# APEX Operations Runbook

## Current incident finding & remediation status

The August 10, 2026 live request returned `502 Bad Gateway` with connection refused. That proves the upstream application was unavailable, but it does not identify whether the cause was a failed build, crashed runtime, bad route, missing environment value, or platform networking. This slice adds `/healthz` and `/readiness`; the required readiness marker is migration `20260811222000`. The proposed `20260811223000` remediation is preserved only as a rejected audit artifact and is not a deployed migration.

## Health contract

- `GET /healthz`: process liveness only; no vendor dependency.
- `GET /readiness`: required Supabase configuration, database reachability, and migration `20260811222000`.
- Admin health should separately display optional integration capability, outbox lag, oldest pending event, dead letters, and worker heartbeat.
- Never return secrets, recipients, message bodies, client identity, policy data, or documents.

## Edge Function & Function Contract Safeguards

- All new edge functions default to `verify_jwt = true` in `supabase/config.toml`.
- Public functions and webhooks are restricted to an explicit, audited `PUBLIC_ALLOWLIST`.
- In-code webhooks (`poke-webhook`, `calendly-webhook`, `instagram-webhook`) fail closed with HTTP 503 if verification credentials are missing and HTTP 401 on signature mismatch.
- Privileged endpoints (`send-email`, `ai-lead-insights`, `score-applicant`, `verify-nipr`, `notify-notes-added`, `notify-stage-change`, `check-overdue-tasks`, `create-va-account`, `set-va-account`) enforce caller JWT and role verification (`requireAuth` / `requireRole`).
- Deployed VA edge functions (`create-va-account`, `set-va-account`) are source-controlled, authenticated, and role-guarded.

## Release procedure

1. Confirm clean review scope and preserve unrelated local changes.
2. Create/verify a restore point.
3. Apply migrations and functions to staging only.
4. Configure placeholders with staging secrets; set `APEX_CONTACT_DRY_RUN=true` for contact smoke tests.
5. Require `npm run check:migration-versions`, `npm run check:function-contracts`, lint, TypeScript ratchet, tests, production build, Deno checks, `/healthz`, and `/readiness`.
6. Smoke role access, Add Agent, call logging, SMS/email preview and dry-run receipt, deal draft recovery, evidence upload, duplicate submit, and deal status transition.
7. Review logs for PII and unhandled errors.
8. Obtain explicit owner authorization before production migration/deployment or a real outbound send.

## Rollback triggers

Rollback immediately for failed readiness, auth/RLS bypass, duplicate deal/contact action, provider resend on retry, lost draft, incorrect metric attribution, PII in an outbound payload/log, or sustained 5xx responses.

## Rollback procedure

1. Stop traffic promotion and dispatcher cron.
2. Disable the new entry points with the release feature gate or redeploy the last known-good web/functions release.
3. Do not delete additive data. Preserve action receipts/outbox/audit rows.
4. Reconcile any `processing` events older than ten minutes; move exhausted work to dead letter.
5. Verify the restored release through liveness, readiness, sign-in, and one read-only role smoke test.
6. Record incident window, commit, migration version, affected IDs, and recovery evidence without PII.

## Contact incident recovery

- `provider_accepted` means the provider accepted the request, not confirmed delivery.
- Retry the same action ID/idempotency key. If a provider receipt already exists, the dispatcher logs/reconciles without resending.
- `fallback_required` means no provider send occurred. Device SMS must never be displayed as sent automatically.
- Respect phone-bad, SMS-consent, and email-unsubscribe state on every retry.

## Production verification still required

External uptime monitor creation, alert routing, staging rollback rehearsal, production platform-log root cause, post-deploy screenshots, and real provider/webhook delivery verification require owner-authorized external access. They are not claimed complete here.

## Galaxy release rubric

Routine production releases run from **10 p.m. to 5 a.m. America/Phoenix**. During the day, build on a branch and use isolated preview data. An active outage can be repaired immediately when Sam authorizes recovery. The release schedule checks the ready queue at 10:15 p.m., 12:15 a.m. and 3:15 a.m. Arizona time. Record each pass on the pull request so the next operator can reproduce it.

Start each new preview from current main. Older Vercel deployment links keep the code they originally shipped. Verify the environment badge and fixture or staging readiness before interacting with a preview. Keep provider and production database credentials scoped to the Production environment.

| Gate | Evidence needed to pass | When the gate fails |
| --- | --- | --- |
| Isolate the change | The branch has an isolated build and synthetic accounts. Exercise data changes on a disposable database. A hosted preview without a separate staging project uses an offline fixture. Use a synthetic signed-in browser for protected flows and a disposable database for SQL. Route notifications to a test destination or fixture. | Keep the change in preview. Never load-test production or send a test sale to the live team. |
| Prove the affected flow | Test the normal entry point on mobile and desktop. For sign-in or navigation changes, record click-to-usable time on the same fixture before and after. On the controlled startup fixture, require a usable dashboard and My Leads within two seconds while the optional profile request stalls for 6.5 seconds. Verify a stalled access check stays closed and offers recovery. | Fix the regression before queuing the commit. |
| Check database cost | For inventory or reporting changes, compare plans and result counts on representative data. For scheduled inventory work, require a two-second lock budget, a twelve-minute statement budget, no overlap and the time of the last complete snapshot. Keep live assignment and suppression checks current. | Move expensive work outside agent hours. Preserve the last complete snapshot and display its age. |
| Check deal delivery | Follow the deal ID from the saved sale to its durable outbox event and intended channel. Rehearse a duplicate event and a transient provider failure in isolation. | Reconcile the original event before a retry. Verify a provider receipt before declaring a Slack post delivered. |
| Queue an exact version | The required verify job and Vercel preview passed. Record the test evidence and rollback or roll-forward step. From trusted main, run `node scripts/galaxy-release.mjs queue PR FULL_SHA`. | The required `galaxy/release-window` branch check stays pending until promotion. A new commit needs its own checks and queue marker. Drafts and unrelated open PRs stay out of the queue. |
| Promote at night | Read `node scripts/galaxy-release.mjs list`. Run `node scripts/galaxy-release.mjs publish PR FULL_SHA` for the first ready candidate. It verifies the current live version and database readiness and merges through protected main. Promote one change at a time. | Leave the current version serving. Resolve any branch conflict and recheck the new commit. |
| Verify the cutover | Run `node scripts/galaxy-release.mjs live MERGE_SHA` to match the merged revision to both live endpoints. Open the affected route and verify its business result. Check migration and worker receipts for backend changes. | Pause further releases. Restore the last good web release or apply a compatible fix. Preserve submitted deals, leads and delivery receipts. |

For an authorized live incident, use `node scripts/galaxy-release.mjs incident PR FULL_SHA "reason"` after testing the recovery patch. This still requires the preview, passing tests, current base and exact commit. Use backward-compatible schema changes so the prior web version continues to work while the new build rolls out. Schedule data backfills separately.

**Never record a migration version in production before its file is on `main`.** `supabase db push` refuses to run when `supabase_migrations.schema_migrations` holds a version that the checked-out repo has no file for, so one early record blocks the deploy of every later merge that carries a migration. On 2026-12-02 version `20261203011000` was recorded while its pull request was still open, and the deploy for the next merge failed behind it. Its file was then landed on `main` unchanged to restore the pipeline. If SQL must reach production before the merge, write it so it can run twice (`create or replace`, `if not exists`, `drop ... if exists`) and let the merge's own deploy record the version. Check for a stranded version with `~/business-ops/scripts/open-loop-sweep.sh --brief` (it prints "DEPLOYS BLOCKED") before queueing or publishing anything that carries a migration.
