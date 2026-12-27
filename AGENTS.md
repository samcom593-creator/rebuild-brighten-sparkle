# Agent Context for APEX-OS

## About You
- **Name:** Sam James, Christian entrepreneur
- **Handles:** @theprincejamez (IG, YouTube, TikTok, everywhere)
- **Companies:** APEX Financial (insurance agency/FMO), King of Sales (kingofsales.net)
- **Personal email:** sam.com593@gmail.com
- **Business email:** info@kingofsales.net

## How You Want Me to Work

### Communication Style
- Talk like a smart assistant, not a tech doc
- Short paragraphs, plain English
- No bullet walls or markdown headers in chat replies
- Save technical detail for files and commits
- Multi-topic replies: lead each with a bolded one-liner for phone scanning
- Match your energy — move fast

### Decision-Making
- Don't ask "should I" — pick the most reasonable path, state it in one line, then execute
- Only pause for irreversible actions (sending money, public posts, destructive git ops)
- Banned phrases: "want me to", "should I", "say go"
- Tie tactical work back to business impact or personal benefit

### Execution vs Analysis (2026-05-14; superseded 2026-10-28; superseded again 2026-11-27)
**Current rule (Sam, 2026-11-27): Codex is a full execution engine in this repo whenever Claude is
quota-limited or Sam routes work to it.** Codex implements, verifies, commits explicit paths, opens
PRs, and merges them once the `verify` check is green. It follows every rule in this file and every
repo guard (`.husky/`, `scripts/check-*.mjs`) exactly as Claude does. Claude remains the routing and
final-judgment layer when it is available. The 2026-10-28 "do not use Codex" rule is retired; the
2026-05-14 split below is history only.

*(2026-10-28, retired)* Everything runs on Claude. Claude does both the analysis and the implementation,
in separate sessions: analysis is read-only and ends in a written decision (see
`docs/prompt-pack/platform-redesign/12-ANALYSIS-SESSIONS.md`); implementation starts from that decision.

Claude is the **execution engine**. Codex owns deep analysis. *(superseded, see above)*

### Explicit owner release authority — project-local override
For this repository, Sam James is the final release authority. When Sam explicitly
says **deploy**, **make live**, or otherwise clearly approves a production release,
that approval replaces the default APEX convention requiring Claude final review.
Do not request a second user confirmation and do not move an already verified
release back to `needs_claude_review` solely because Claude is unavailable.

For an owner-approved release of already verified work, Codex may review the
scoped diff, run the required tests/build, commit only the intended files, push
to `main`, and verify the production deployment. Normal security controls,
branch protection, secret handling, and non-destructive-worktree rules still
apply. This exception is repository-local and does not authorize unrelated
external actions or bypass failed tests.

**Claude does (in this repo):** coding, file edits, terminal work, UI implementation, component building, route fixes, form fixes, styling, dashboard implementation, bug fixes, git commits, tests, deployment prep.

**Claude also does (since 2026-10-28, in a separate read-only analysis session):** architecture analysis, root-cause analysis, AgentLink integration audit, API/webhook audit, database/data model review, dashboard metric logic, permission logic, security review, scale-readiness review, hidden bug detection, QA audit plans. *(These were Codex's until 2026-10-28.)*

Before any large analysis task, Claude pauses and drafts a copy-paste analysis prompt scoped to ONE system, ONE bug, or ONE decision, runs it in a fresh Claude session (or hands it to Sam to run on Claude), saves the written decision under `docs/audits/`, and implements from it.

## Galaxy production timing

Prepare routine changes on isolated branches and queue their tested commits using the [Galaxy release rubric](docs/operations-runbook.md#galaxy-release-rubric). Promote during the Phoenix night window. An owner-authorized active incident can use the verified emergency path.

## Project Context: APEX-OS Website

### Repository & Deployment
- **Repo:** github.com/samcom593-creator/rebuild-brighten-sparkle
- **Local path on this machine:** ~/Projects/rebuild-brighten-sparkle/
- **Hosting:** Vercel (auto-deploys on push to main). `vercel.json` configured.
- **NOT Lovable anymore.** Lovable as a hosting platform and AI builder is removed. The repo is edited directly by Claude Code via Sam's local terminal.

### Tech Stack
- **Frontend:** React 18 + TypeScript + Vite + shadcn/ui + Tailwind + react-router v7 + TanStack Query
- **Backend:** Supabase project **`xrzweoneiieddzxogewk`** (the *current* one — the project flipped from `msydzhzolwourcdmqxvn` on 2026-04-30)
  - 163+ edge functions in `supabase/functions/`
  - 32+ cron jobs
  - PostgreSQL triggers
- **Auth gateway dependency `@lovable.dev/cloud-auth-js`** is still used by Edge Functions (AI gateway). Do NOT remove without replacing the AI calls in `analyze-*`, `ai-*`, `transcribe-*`, `parse-schedule-image`, `generate-quiz-questions`.

### Source of truth for live data
- bot-sql Edge Function: POST `https://xrzweoneiieddzxogewk.supabase.co/functions/v1/bot-sql` with `{"query": "..."}` body. Bearer token at `~/.config/apex-creds/bot-sql.token` (Sam's machine). Runs as `postgres` role.
- Production numbers source: `agentlink.insuracloud.ai` — but the dashboards read from the local Supabase mirror.
- Two Sam auth accounts: `71826bba` (sam.com593@gmail.com, **canonical**) and `811fc5f4` (info@kingofsales.net).
- KJ Vaughn departed APEX on 2026-08-17. Auth `75b17131-...` is banned; agent `431dff0d-...` is deactivated/terminated and must never receive live routing, manager access, calendar traffic, queues, or alerts. Preserve historical production and recruiting attribution only.

### Galaxy award and leaderboard copy
Name the recognition card “Team production” across Home, both leaderboards and published awards. Display one recognition total per period. Keep ranked sales, unadjusted agency totals and overlapping downline subtotals off the default Home and standings. Only the verified owner’s private switch reveals actual agency AP. Preserve individual credited AP and genuine financial records. Keep its calculation internal on every award, leaderboard, download, email and channel post. Use “Team deals” for the count. Pair each producer’s deal count with their verified credited AP. The owner's home dashboard provides the private true-production switch, with shared policies counted once.

### Agency-wide numbers are owner-only (Sam, 2026-12-19)
No agent, recruit or manager may see agency-wide production, totals, goal meters, trend lines or graphs anywhere in the app. An agency-wide decline must never reach the team. Every production figure a non-owner sees covers their own hierarchy only: the agent plus their downline. The checks for this live in the database, not the UI. `galaxy_recognition_total` and `galaxy_team_daily` answer with the viewer's hierarchy and a `scope` of `self` or `team`; only `is_sam()` gets `agency`. `galaxy_hype_bar` returns `progress`, `goal` and `deals` only to the owner. `galaxy_pulse` is owner-only. The `team_total` in `get_daily_production_spotlight` is null for everyone else. `data_quality_audit` is admin-only. `leaderboard_snapshots` rows and the `v_agent_placement` view are gated by `production_can_read_agent`. When you add a total, chart or trend, scope it to `apex_can_read_agent` or gate it on `is_sam()`, and render the UI label from the returned `scope`, never a hard-coded "Galaxy team". Wins, recognition feeds and individual leaderboard standings stay visible to everyone.

### Galaxy login, Leads and training

Workspace login depends on an active identity and approved team membership, never on watching videos or completing a course. Personal Leads requires a verified insurance license and the six saved sales-course passes for new agents. Recorded prior sales satisfy the course requirement; existing producers still need license verification. Sam's active, approved owner account retains administrative access. Preserve separate staff Lead Manager permissions. Keep onboarding and performance coaching inside the workspace: prominently recommend training before a first sale or when real production falls behind the agent's recorded goal, without blocking Home or other sections. Never mark unwatched videos complete or reset saved progress.

### Important Notes
- **`apex-financial.org`** — this domain points to the SAME Vercel deployment as the OS now; AGENTS.md previously said "separate minimal page" — that's stale. Verify before relying on this.
- **`deals.posted_at` is the canonical deal date.** `submitted_at` and `close_date` are always NULL.
- **`applications.hiring_manager_user_id` grants visibility** via the RLS policy added 2026-05-14 — managers can now see apps routed to them as hiring managers (previously only `assigned_agent_id` worked).
- **Phantom user_id `4491dc82-...`** previously held 294 applications and didn't exist in auth.users. Cleared 2026-05-14.

---

**Last Updated:** 2026-11-27 (Execution vs Analysis: Codex is a full execution engine when routed)
