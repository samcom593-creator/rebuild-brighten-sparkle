#!/usr/bin/env bash
# Keep supabase/config.toml in sync with supabase/functions/*.
#
# Rule: New functions default to `verify_jwt = true`.
# Public exceptions MUST be in the explicit PUBLIC_ALLOWLIST below.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="$REPO_ROOT/supabase/config.toml"
FUNCS_DIR="$REPO_ROOT/supabase/functions"

if [ ! -f "$CONFIG" ]; then
  echo "ERROR: $CONFIG not found" >&2
  exit 1
fi
if [ ! -d "$FUNCS_DIR" ]; then
  echo "ERROR: $FUNCS_DIR not found" >&2
  exit 1
fi

# Explicit allowlist of endpoints that are intentionally verify_jwt = false
# because they verify HMAC signatures/secrets in-code or serve public forms/feeds.
PUBLIC_ALLOWLIST=(
  # daily-brief: verifies Bearer apex_bot_token in-code (MP-443). It CANNOT be
  # verify_jwt=true: its only caller is pg_cron apex-daily-brief-7am-ct sending a
  # 64-char hex token, not a JWT — and the gateway accepts the public anon key
  # anyway, so verify_jwt would not be a boundary for a service-role endpoint.
  "daily-brief"
  "consume-invite-token"
  "ics-feed"
  "submit-application"
  # submit-licensing-proof / submit-licensing-milestone (WP2): application_id-gated
  # anon writes from /status/:id; rationale in check-function-contracts.mjs.
  "submit-licensing-proof"
  "submit-licensing-milestone"
  "seminar-confirmation"
  "seminar-register"
  "update-application-referral"
  "poke-webhook"
  "calendly-webhook"
  "instagram-webhook"
  "manychat-webhook"
  "readymode-webhook"
  "telegram-webhook"
  "stripe-webhook-lead-purchase"
  "track-email-click"
  "track-email-open"
  "unsubscribe"
  "manager-signup"
  "applicant-checkin"
  "applicant-ask"
  "get-public-recruiters"
  "submit-contracting-intake"

  "contracting-downline"  # MP-304: the one contracting link (public resolve/join; see check-function-contracts.mjs)
  "numbers-reminder"
  "resend-suppression-sync"   # pg_cron bot bearer; in-handler gate (check-function-contracts.mjs)
  "manager-daily-digest"      # pg_cron job 19 bot bearer; in-handler gate (PL-WIB-DIGEST-GATE)
  "owner-daily-overview"      # pg_cron owner-daily-overview-tick bot bearer; requireSendAuth then owner uid only (MP-302)
  "send-followup-emails"      # pg_cron job 108 bot bearer; in-handler gate (PL-WIB-DIGEST-GATE)
  "slack-identity-admin"
  # MP-441 — RECOVERED FROM PROD, not a new decision. These two are ACTIVE in
  # the project today with verify_jwt=false (read live from the management API
  # 2026-09-05: billing-portal-redirect v145, daily-brief v138, apex-ai-nudge
  # v137). They are listed here BEFORE their source is recovered into
  # supabase/functions/, because the order matters and gets this backwards
  # exactly once: this script defaults an unlisted directory to
  # verify_jwt = true, the deploy workflow pushes only the functions a commit
  # changed, so the very commit that restores billing-portal-redirect's source
  # would also flip a LIVE public endpoint to JWT-required. That endpoint
  # generates Stripe billing-portal sessions from ?t=<uuid> rescue links, so
  # the break would land on customers trying to pay, and nothing in this repo
  # would say why. daily-brief and apex-ai-nudge already carry an explicit
  # verify_jwt = false stanza in config.toml so this script skips them; they
  # are named here so the allowlist is the one place that answers "is this
  # endpoint public", rather than the answer living in two files that can drift.
  #
  # THIS IS A RECORD OF EXPOSURE, NOT AN ENDORSEMENT. daily-brief is proven
  # readable with no Authorization header at all (see the ledger for the live
  # 200). The fix is NOT to delete these lines — both crons authenticate with
  # apex_bot_token, which is not a JWT, so verify_jwt = true refuses them and
  # kills the 7am brief and the applicant nudge cadence. It is an in-code
  # bearer check, which is what "verify secrets in-code" above already means.
  "billing-portal-redirect"
  # MP-491 — the same rule, found by sweeping for it instead of waiting to be
  # told. These three authenticate Bearer <apex_bot_token> in-handler exactly as
  # daily-brief does. agentlink-clients-sync was not latent: it was defaulted to
  # verify_jwt = true here on 2026-08-20, deployed, and its pg_cron caller has
  # been getting 401 UNAUTHORIZED_INVALID_JWT_FORMAT ever since —
  # agentlink_clients_sync_log stopped 2026-08-24T12:30:03Z while
  # cron.job_run_details went on recording "succeeded" 333 times, because that
  # column reports whether net.http_post enqueued, not whether anything answered.
  # The other two were still verify_jwt=false in prod and would have died on
  # their next deploy. Removing these lines re-arms all three.
  "agentlink-clients-sync"
  "slack-unlicensed-welcome"
  "content-library"
  "content-thumb"
  # MP-492 — NOT new decisions. Each of these eight is already
  # verify_jwt = false in config.toml AND already carries a written, gate-READ
  # rationale in check-function-contracts.mjs's PUBLIC_ALLOWLIST. They were
  # missing HERE, which is the direction that fails silently.
  #
  # This script only writes a stanza when one is ABSENT. So the hazard is not
  # today's tree (every function directory has a stanza; measured 227/227). It
  # is the commit that removes a stanza while its directory survives — then
  # this script supplies the default, and for these eight the default was
  # `true`. verify_jwt = true refuses `Bearer <apex_bot_token>` at the gateway
  # with UNAUTHORIZED_INVALID_JWT_FORMAT, so the caller dies before the handler
  # runs and pg_cron still records "succeeded". That is MP-491 exactly, which
  # cost agentlink-clients-sync sixteen silent days.
  #
  # LATENT, and measured as such: across 144 commits touching config.toml, 34
  # stanzas have been removed and 0 of them left a surviving directory — every
  # removal so far retired the function alongside it. This closes the direction
  # before it is exercised, and adds nothing to today's output (proven: running
  # this script leaves config.toml byte-identical).
  #
  # The reverse containment is deliberately NOT asserted. This list may name a
  # function the security allowlist does not: billing-portal-redirect is
  # pre-registered before its source is recovered, and daily-brief is a RECORD
  # OF EXPOSURE (readable with no Authorization header at all), which must not
  # be promoted into an allowlist whose entries mean "reviewed and gated".
  "content-share"
  "discord-webhook-notify"
  "free-leads-weekly-alerts"
  "license-milestone-sms-drain"
  "onboarding-call-invites"
  "provision-agent-accounts"
  "site-shell-watch"
  "slack-announce"
  "slack-admin"
  # contracting-sheet-sync (2026-10-14): gates in-handler on `Bearer <APEX_BOT_TOKEN>` or an admin JWT; its 15-minute
  # pg_cron caller presents the vault bot token, which the gateway would refuse before the handler ran.
  "contracting-sheet-sync"
  "contracting-sheet-csv"
  # social-lead-csv (MP-308 wave 2): same contract, feed key social_lead_feed_key; a download link carries no JWT.
  "social-lead-csv"
  # interview-outcome (MP-309): signed one-tap outcome links from Sam's phone; HMAC under the bot token in-handler.
  "interview-outcome"
  # MP-415 — the eight classified in check-function-contracts.mjs's
  # PUBLIC_CONTRACT. Seven refuse an unproven caller in code (verified against
  # scripts/lib/in-handler-gate.mjs on every run); brand-collab is the public
  # King of Sales collab form. They are here because this file is the direction
  # that fails SILENTLY: absent a stanza, this script writes verify_jwt = true
  # over a reviewed public endpoint and the gateway then refuses its non-JWT
  # caller before the handler runs, while pg_cron keeps recording 'succeeded'.
  # That is the sixteen-day death agentlink-clients-sync already paid for.
  "brand-collab"
  "brand-photo-upload"
  # MP-BRAND-ENGINE (2026-11-12): contracts declared in check-function-contracts.mjs.
  # brand-metrics-ingest / glowup-nurture gate on a stored key (x-brand-key / x-cron-key);
  # glowup-lead / proof-wall are public by design for sell4daddy.com.
  "brand-metrics-ingest"
  "glowup-nurture"
  "glowup-lead"
  "proof-wall"
  "cron-inbound-brain-health"
  # monday-starter-reminders: Sunday pg_cron caller presents a vault hex secret,
  # gated in-handler (rationale in check-function-contracts.mjs).
  "monday-starter-reminders"
  # test-email-flows (2026-10-07): PL-WIB-TEST-EMAIL-FLOWS-AUTH added requireSendAuth
  # (service key or admin/manager JWT) in-handler and registered it reviewed-public in
  # check-function-contracts.mjs, but not here — so parity failed. verify_jwt stays false;
  # the gateway would refuse the service-key/bot caller before the handler's own auth runs.
  "test-email-flows"
  # send-admin-email (2026-10-08): same gate, same reason. Its pg callers present
  # an sb_secret service key, which is not a JWT; verify_jwt = true would refuse it.
  "send-admin-email"
  # send-instagram-dm (2026-10-08): same gate, same reason. Every caller presents
  # the sb_secret service key, which is not a JWT.
  "send-instagram-dm"
  # send-notification (2026-10-08): same gate (any_authenticated floor). Its
  # service-key callers present sb_secret, which is not a JWT.
  "send-notification"
  # send-aged-lead-email (2026-10-08): same gate (any_authenticated floor).
  # send-batch-blast calls it with the sb_secret service key, which is not a JWT.
  "send-aged-lead-email"
  # bulk-agent-message, send-batch-blast (2026-10-08): same gate, admin_or_manager
  # floor. The gateway accepts the public anon key, so the gate is in the handler.
  "bulk-agent-message"
  "send-batch-blast"
  # The four applicant blasts (2026-10-08): same gate, admin_or_manager floor.
  "send-reapply-blast"
  "send-seminar-invite-blast"
  "send-bulk-unlicensed-outreach"
  "bulk-send-licensing"
  # Two more blasts (2026-10-10): same gate, admin_or_manager floor.
  "send-unlicensed-process-update"
  "bulk-resend-course-emails"
  # send-sms-via-email (2026-10-09): same gate, admin_or_manager floor. Both
  # callers present the sb_secret service key, which is not a JWT.
  "send-sms-via-email"
  # notify-deal-alert (2026-10-10): same gate, admin_or_manager floor. No callers.
  "notify-deal-alert"
  # send-push-optin-email (2026-10-11): same gate, admin_or_manager floor.
  # Caller NotificationHub (requireAdmin) on the user JWT.
  "send-push-optin-email"
  # 18 no-caller senders (2026-10-11): requireSendAuth, admin_or_manager. The
  # inactive cron rows for outreach-sender and send-license-milestone present
  # the service key, which is not a JWT, so verify_jwt stays false.
  "apex-evening-report"
  "apex-morning-brief"
  "apex-weekly-report"
  "generate-monthly-awards"
  "licensing-stage-nudge"
  "notify-missed-dialer"
  "notify-module-progress"
  "notify-test-reminder"
  "notify-top-performer"
  "notify-training-reminder"
  "nudge-unworked-applications"
  "run-licensing-checkups"
  "send-course-hurry-emails"
  "send-daily-checkin-prompt"
  "send-daily-producer-spotlight"
  "send-weekly-analytics"
  "send-license-milestone"
  "outreach-sender"
  # 3 admin-button senders (2026-10-14): requireSendAuth, admin_or_manager.
  "request-agent-photos"
  "send-agent-nudge"
  "send-plaque-batch"
  # 2 staff-page senders (2026-10-14): requireSendAuth, floor "staff".
  "send-calendly-invite"
  "send-couldnt-reach-email"
  # send-candidate-confirmation (2026-10-14): requireSendAuth, service-key caller.
  "send-candidate-confirmation"
  # send-post-call-followup (2026-10-14): requireSendAuth, floor "staff_or_agent".
  "send-post-call-followup"
  # notify-agent-login (2026-10-14): requireSendAuth, service-key caller (simple-login).
  "notify-agent-login"
  # welcome-new-agent (2026-10-14): requireSendAuth, service-key caller (add-agent).
  "welcome-new-agent"
  # send-plaque-recognition (2026-10-15): requireSendAuth staff_or_agent; service-key callers.
  "send-plaque-recognition"
  # send-licensing-instructions (2026-10-15): requireSendAuth staff_or_agent; service-key callers.
  "send-licensing-instructions"
  # schedule-interview (2026-10-15): requireSendAuth staff_or_agent; InterviewScheduler on the user's JWT.
  "schedule-interview"
  # confirm-agent-removal (2026-10-15): requireSendAuth staff on the POST; approve/deny links carry an HMAC token.
  "confirm-agent-removal"
  # 19 admin "Run now" senders (2026-10-14): requireSendAuth, admin_or_manager.
  # check-daily-plaques calls check-team-milestones with the service key, which
  # is not a user JWT, so verify_jwt stays false.
  "check-abandoned-applications"
  "check-comeback-milestones"
  "check-daily-plaques"
  "check-early-performance"
  "check-low-aop-friday"
  "check-monthly-milestones"
  "check-recruiting-milestones"
  "check-stale-onboarding"
  "check-streak-milestones"
  "check-team-milestones"
  "check-weekly-milestones"
  "detect-dropped-leads"
  "detect-ghosted-applicants"
  "detect-production-gaps"
  "notify-attendance-reminder"
  "notify-low-close-rate"
  "notify-no-deal-today"
  "send-proactive-coaching"
  "send-sam-morning-report"
  "cron-newhire-portal-login"
  "instagram-comments-backfill"
  # instagram-dm-nudge (MP-305 wave 3): pg_cron apex-instagram-dm-nudge every 10 min sends the
  # vault apex_bot_token, not a JWT; the function verifies it in-code. Already approved public by
  # the security guard; listed here so a lost stanza can never flip it to verify_jwt=true.
  "instagram-dm-nudge"
  "instagram-token-keepalive"
  # instagram-dm-replay: fired by trg on system_settings.meta_instagram_token (019db365); reviewed public per the security guard.
  "instagram-dm-replay"
  "youtube-auth"
  "youtube-comments"
  # money-inbox-classify (MP-309b): the money-inbox daemon calls it with the service-role key and
  # the handler refuses every other caller with 401 (presentsServiceKey). Reviewed public by the guard.
  "money-inbox-classify"
  # ig-trial-reel-publish (MP-311): reviewed in_handler_gate by the security guard; listed here so
  # the writer and the guard agree.
  "ig-trial-reel-publish"
  # reactivation-send (2026-11-12): pg_cron caller, x-reactivation-key compared in constant time in-handler.
  "reactivation-send"
  # contracting-nudge-sweep (MP-CONTRACTING-MGN-LINK, 2026-11-17): daily pg_cron caller presents the
  # vault apex_bot_token (not a JWT), verified in-handler; already verify_jwt=false in config.toml and
  # reviewed public by the security guard. Listed here so a lost stanza can never flip it to
  # verify_jwt=true and silently kill the nudge sweep — the MP-491 sixteen-day death.
  "contracting-nudge-sweep"
  # lead-number-finder (Sam 2026-12-29): hourly pg_cron caller presents the apex_bot_token bearer (not a JWT);
  # the handler compares it against SERVICE_ROLE / APEX_BOT_TOKEN in constant time before any read, paid
  # lookup or write. Reviewed public in check-function-contracts.mjs (in_handler_gate, verified).
  "lead-number-finder"
  # dialer-hook (MP-311, 2026-12-09): the Galaxy Dialer cannot present a JWT or a header; two keys in
  # the URL, compared in constant time in the handler (403). Reviewed url_token by the security guard.
  "dialer-hook"
  # dialer-supervise (2026-12-11, PR 415): Live floor; signed-in user JWT checked in the handler
  # (auth.getUser, 401) plus galaxy_dialer_can_supervise as the caller (403). Reviewed in_handler_gate.
  "dialer-supervise"
)

is_public() {
  local name="$1"
  for item in "${PUBLIC_ALLOWLIST[@]}"; do
    if [ "$item" = "$name" ]; then
      return 0
    fi
  done
  return 1
}

added=()
for dir in "$FUNCS_DIR"/*/; do
  [ -d "$dir" ] || continue
  name="$(basename "$dir")"
  [ "$name" = "_shared" ] && continue
  [ "$name" = "tests" ] && continue

  if ! grep -qE "^\[functions\.${name}\]" "$CONFIG"; then
    if is_public "$name"; then
      printf '\n[functions.%s]\nverify_jwt = false\n' "$name" >> "$CONFIG"
    else
      printf '\n[functions.%s]\nverify_jwt = true\n' "$name" >> "$CONFIG"
    fi
    added+=("$name")
  fi
done

if [ "${#added[@]}" -eq 0 ]; then
  echo "config.toml already in sync with functions/"
else
  echo "Registered ${#added[@]} missing function(s) in config.toml:"
  printf '  - %s\n' "${added[@]}"
fi
