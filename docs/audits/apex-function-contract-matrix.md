# APEX Function Contract Matrix

Generated: 2026-12-29T22:20:20.392Z
Repository: `/private/tmp/claude-501/s/661028317319/scratchpad/wt-finder`

## Inventory Summary

- Total Local Edge Functions: **273**
- Configured in `config.toml`: **274**
- Invoked Edge Functions in Source: **105**
- Invoked RPC Calls in Source: **492**
- SQL Functions in Migrations: **1499**

## Edge Function Auth & Verification Contracts

| Function Name | Local Source | config.toml Entry | verify_jwt | Classification | Status |
| --- | --- | --- | --- | --- | --- |
| `add-agent` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `admin-sql` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `agent-signup` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `agentlink-clients-sync` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `agentlink-cookie-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `agentlink-import` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `ai-assistant` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `ai-lead-insights` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `analyze-call-transcript` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `analyze-content-item` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-ai-nudge` | NO | Yes | `false` | Authenticated JWT | DEBT: no local source; public but not allowlisted |
| `apex-alert-dispatch` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-audit-engine` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-bootstrap` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-evening-report` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `apex-exec` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-mcp` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `apex-morning-brief` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `apex-outbox-dispatcher` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `apex-weekly-report` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `applicant-ask` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `applicant-checkin` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `applicant-magic-link` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `applicant-self-report` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `assistant-add-interview` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `backfill-plaque-images` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `bot-sql` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `brand-collab` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `brand-metrics-ingest` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `brand-photo-upload` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `bulk-agent-message` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `bulk-resend-course-emails` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `bulk-send-licensing` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `calendly-backfill` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `calendly-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `call-lab-evaluate` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `call-lab-tts` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `call-lab-turn` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `cfo-notify` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `check-abandoned-applications` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-churn-risk` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `check-comeback-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-daily-awards` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `check-daily-plaques` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-early-performance` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-email-status` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `check-low-aop-friday` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-monthly-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-overdue-tasks` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `check-recruiting-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-stale-onboarding` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-streak-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-team-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `check-weekly-milestones` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `claim-account` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `client-service` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `confirm-agent-removal` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `consume-invite-token` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `content-library` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `content-share` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `content-thumb` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `contracting-downline` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `contracting-nudge-sweep` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `contracting-sheet-csv` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `contracting-sheet-sync` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `create-agent-from-leaderboard` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `create-lead-checkout` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `create-new-agent-account` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `create-va-account` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `cron-inbound-brain-health` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `cron-newhire-portal-login` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `daily-brief` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `dedupe-aged-leads` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `detect-dropped-leads` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `detect-duplicates` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `detect-ghosted-applicants` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `detect-inactive-agents` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `detect-production-gaps` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `dialer-hook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `dialer-supervise` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `discord-webhook-notify` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `ethos-consumer-campaign` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `ethos-sheet-sync` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `free-leads-weekly-alerts` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `gcal-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `generate-award-graphics` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `generate-magic-link` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `generate-monthly-awards` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `get-active-managers` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `get-public-recruiters` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `get-vapid-public-key` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `glowup-lead` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `glowup-nurture` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `ics-feed` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `ig-trial-reel-publish` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `ig-voice-broadcast` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `instagram-auth` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `instagram-comments-backfill` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `instagram-dm-nudge` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `instagram-dm-replay` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `instagram-token-keepalive` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `instagram-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `insuracloud-outbox` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `insuracloud-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `interview-outcome` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `interviews-outcome` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `interviews-pipeline` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `lead-number-finder` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `lead-recording-url` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `license-milestone-sms-drain` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `licensing-stage-nudge` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `link-account` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `log-production` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `manager-daily-digest` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `manager-signup` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `manychat-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `merge-agent-records` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `metricool-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `mirror-agents-backfill` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `monday-starter-reminders` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `money-inbox-classify` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `morning-brief` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `myday-todoist` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `next-step-dispatch` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-aflac-submitted` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `notify-agent-contracted` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-agent-live-field` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-agent-login` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-all-managers-leaderboard` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-attendance-reminder` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-comeback-alert` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-course-complete` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `notify-course-started` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-deal-alert` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-deal-submitted` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-hire-announcement` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-lead-assigned` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-low-close-rate` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-manager-downline-production` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-manager-referral` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-missed-dialer` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-module-progress` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-no-deal-today` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-notes-added` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-production-submitted` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-rank-passed` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-seminar-signup` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-set-goals` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-stage-change` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-streak-alert` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-test-reminder` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-test-scheduled` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `notify-top-performer` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notify-training-reminder` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `notion-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `nudge-unworked-applications` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `numbers-reminder` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `onboarding-call-invites` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `onboarding-nudge-sweep` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `outreach-sender` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `overseer-bot` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `owner-daily-overview` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `owner-priority-sms` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `parse-schedule-image` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `personal-task-create` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `poke-pusher` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `poke-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `post-deal` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `post-plaque-to-instagram` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `postiz-bridge` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `postmark-approval-monitor` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `proof-wall` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `provision-agent-accounts` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `reactivation-send` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `readymode-ingest` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `readymode-recording-url` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `readymode-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `readymode-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `render-all-plaques` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `request-agent-photos` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `resend-suppression-sync` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `reset-agent-password` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `resolve-ref-slug` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `run-licensing-checkups` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `schedule-auto-populate` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `schedule-interview` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `score-applicant` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `self-enroll-course` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `seminar-confirmation` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `seminar-register` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `seminar-reminder-tick` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `send-abandoned-followup` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-admin-email` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-aged-lead-email` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-agent-nudge` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-agent-onboarding-email` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-agent-portal-login` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-batch-blast` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-bulk-email` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-bulk-portal-logins` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-bulk-unlicensed-outreach` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-calendly-invite` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-candidate-confirmation` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-couldnt-reach-email` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-course-enrollment-email` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-course-hurry-emails` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-course-reminder` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-daily-checkin-prompt` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-daily-producer-spotlight` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-email` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-followup-emails` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-instagram-dm` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-license-milestone` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-licensing-instructions` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-licensing-sequence` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-login-to-manager` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-notification` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-numbers-reminder` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-outreach-email` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `send-outstanding-performance` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-password-reset` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-plaque-batch` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-plaque-recognition` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-post-call-followup` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-proactive-coaching` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-push-notification` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `send-push-optin-email` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-reapply-blast` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-sam-morning-report` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-seminar-invite-blast` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-sms-auto-detect` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `send-sms-via-email` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-unlicensed-process-update` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-weekly-analytics` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `send-whatsapp-onboarding-blast` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `set-va-account` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `setup-agent-password` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `simple-login` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `siri-command` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `site-shell-watch` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `slack-admin` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `slack-announce` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `slack-identity-admin` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `slack-integration-health` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `slack-unlicensed-welcome` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `social-lead-csv` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `stripe-sync` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `stripe-webhook-lead-purchase` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `submit-application` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `submit-contracting-intake` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `submit-licensing-milestone` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `submit-licensing-proof` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `system-health-autopilot` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `system-health-check` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `telegram-drain` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `telegram-webhook` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `test-email-flows` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `track-email-click` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `track-email-open` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `training-recording-url` | Yes | Yes | `true` | Authenticated JWT | PASS |
| `transcribe-call` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `trigger-new-hire-flow` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `unsubscribe` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `update-application-referral` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `update-user-email` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `validate-signup-token` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `verify-magic-link` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `verify-nipr` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `welcome-new-agent` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `xcel-csv-ingest` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `xcel-gmail-pull` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `xcel-import` | Yes | Yes | `false` | Authenticated JWT | DEBT: public but not allowlisted |
| `youtube-auth` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |
| `youtube-comments` | Yes | Yes | `false` | Public / Webhook In-Code Verified | PASS |

## Invoked RPC Coverage (informational)

Absence here is NOT a defect. Postgres functions in this project are routinely
applied by hand through bot-sql and never round-tripped into
`supabase/migrations`, so this directory does not model the deployed database.
`apex-doctor` queries `pg_proc` and is the authority on deployed state.

- Invoked RPCs: **492**
- Also declared in this commit's migrations: **484**
- Declared only in the database: **8**
