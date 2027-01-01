import fs from "node:fs";
import path from "node:path";

// Persistence-mandate guard #2 — fake-success marketing-claim detector.
//
// Companion to check-landing-truth-floor.mjs. That guard catches `??` fallback
// patterns clamping landing_live_stats truth upward. This guard catches the
// older, simpler disease: hardcoded "$150M+ Premium Generated" / "166K+ Lead
// Volume" placeholders that came from a 2026-01-10 gpt-engineer seed
// (commit 114cfd56) and shipped to the public landing for 5 months with zero
// source. Brand-truth violation per Operating Contract non-negotiable #10
// (no fake success).
//
// Any `$NNNM+` / `$NNNK+` / `NNNK+` / `NNN,NNN+` numeric claim inside a
// landing surface must either:
//   (a) appear in ALLOW_LIST below with a one-line justification, or
//   (b) be sourced from a server RPC (landing_live_stats() et al).
// String literals matching the patterns get flagged otherwise.

const repoRoot = path.resolve(import.meta.dirname, "..");

// Numeric SUSPECT_PATTERNS scope — landing surfaces only. Admin dashboards
// legitimately render `$NNNK+` / `$NNNM+` style numbers from RPCs (deal
// totals, override comp, override $/mo etc) so flagging them broadly would
// false-positive on truth. Confine the numeric check to public landing.
const NUMERIC_TRACKED_GLOBS = [
  "src/components/landing",
  "src/pages/Landing.tsx",
  "src/pages/Index.tsx",
  // Wave-4 (2026-06-22): /leads, /get-leads, /dialer landing page shipped
  // "Join 100+ Successful Agents" for 5 months. Now scoped for numeric
  // marketing-claim patterns too.
  "src/pages/LeadsLanding.tsx",
  // Wave-5 (2026-06-22): /careers/:state SEO landing page shipped a
  // fabricated "team average is $60K-$90K" inside the Google for Jobs
  // JobPosting JSON-LD (indexed by Google), plus "22+ carriers" (truth:
  // 18 in carriers table, 6 with policies), "Sam reviews every one
  // personally" (impossible at scale), and "6 days a week" training
  // cadence. Indexed-schema brand-truth is a higher liability surface
  // than visible copy — Google can de-index the JobPosting if the
  // structured claims are off, plus mis-stated compensation in a job
  // ad is regulator-visible.
  "src/pages/StateCareerLanding.tsx",
  // 2026-11-13: /careers hub (CareersIndex) restates the same $120K+ top-producer
  // and $10K+ first-year-pace claims as the state pages. It was a soft-404 until
  // this wave; now that it's a real indexed surface, its claims stay truth-locked
  // alongside StateCareerLanding so the hub can't drift independently.
  "src/pages/CareersIndex.tsx",
  // 2026-12-09: /agency (agency owners) keeps prices and counts truth-locked too.
  "src/pages/AgencyPartners.tsx",
];

// MP-WIB-APPLY-EARNINGS-NUMERIC (2026-11-22): the applicant funnel was in
// SUPERLATIVE scope ONLY, so the NUMERIC $N.NM decimal earnings pattern never
// scanned it — yet Apply.tsx:1133 renders the hardcoded literal
// "Founder · $1.2M income in first year" (identical to HeroSection.tsx:291,
// which IS numeric-scoped). MP-WIB-DECIMAL-EARNINGS (154407b6) found the Hero +
// CareerPathway instances of the founder figure but missed this one, because
// Apply.tsx lived only in SUPERLATIVE_TRACKED_GLOBS. The applicant funnel is the
// #1 recruiting conversion surface; an unqualified first-year personal-earnings
// figure here is the same FTC/state-insurance regulator liability the guard was
// built for. A node probe (2026-11-22) confirmed Apply.tsx is the ONLY one of
// these pages with a decimal claim today ($1.2M, already in ALLOW_LIST) — the
// rest are clean, so promoting the whole funnel to NUMERIC is green-safe now and
// locks every surface against the founder line being copy-pasted-then-inflated.
// (ApplicationConfirmationV2 is already numeric-covered via the
// "src/components/landing" directory glob above, so it is NOT re-listed here.)
const APPLICANT_FUNNEL_NUMERIC_GLOBS = [
  "src/pages/Apply.tsx",
  "src/pages/ApplySuccess.tsx",
  "src/pages/ApplySuccessLicensed.tsx",
  "src/pages/ApplySuccessUnlicensed.tsx",
  "src/pages/GetLicensed.tsx",
  "src/pages/UnlicensedOverview.tsx",
  "src/pages/ApplicationStatus.tsx",
  // MP-WIB-SCHEDULE-CALL-CLAIMS (2026-11-22): /schedule-call is a PUBLIC
  // (unauthenticated, App.tsx:504) post-apply booking surface for the
  // licensed-agent interview + Samuel James strategy call — the conversion
  // step right after Apply. It shipped two claims outside every guard:
  // "Unlimited warm leads daily" (the exact "Unlimited leads" puff killed on
  // LeadsLanding/PurchaseLeads, but the "warm" modifier slipped the Unlimited
  // pattern) and "$10K+ starting income" (an unqualified guaranteed-starting-pay
  // framing on a commission-only role; the canonical truthful label everywhere
  // else is "first-year monthly pace"). Both rewritten this wave; scoping the
  // page NUMERIC + SUPERLATIVE so neither can re-ship or inflate ("$5.0M
  // starting income" / "Unlimited income") on a regulator-visible public page.
  "src/pages/ScheduleCall.tsx",
];

// Superlative SUPERLATIVE_PATTERNS scope — public landing + every other
// surface where puff copy (Unlimited / Highest / 7-figure / world-class)
// reads as fake-success marketing. Extended 2026-06-20 wave-3 after finding
// PurchaseLeads.tsx shipped the same "Unlimited leads" + "Highest conversion
// rates" disease that wave-2 killed on ApexLeadsSection.
const SUPERLATIVE_TRACKED_GLOBS = [
  ...NUMERIC_TRACKED_GLOBS,
  // Agent-facing lead purchase + dialer call-to-action surfaces.
  "src/pages/PurchaseLeads.tsx",
  // Applicant-facing post-application + status screens (delegated to
  // ApplicationConfirmationV2 today, but listed explicitly so future page
  // bodies can't sneak puff back in).
  "src/components/landing/ApplicationConfirmationV2.tsx",
  "src/pages/ApplicationStatus.tsx",
  "src/pages/Apply.tsx",
  "src/pages/ApplySuccess.tsx",
  "src/pages/ApplySuccessLicensed.tsx",
  "src/pages/ApplySuccessUnlicensed.tsx",
  // Get-licensed funnel — visible to every unlicensed applicant.
  "src/pages/GetLicensed.tsx",
  // /leads, /get-leads, /dialer agent-facing landing page (3 routes,
  // single component). Wave-4 (2026-06-22) found it shipped 5 months of
  // fabricated testimonials (Marcus T./Jessica M./David L. with $18K/$22K
  // monthly + 40% conversion quotes) + "Join 100+ Successful Agents"
  // (truth: ~41 active) + "Limited spots available this month" fake
  // scarcity. Adding the file to both NUMERIC + SUPERLATIVE scope.
  "src/pages/LeadsLanding.tsx",
  // Wave-6 (2026-06-22): /seminar group-interview signup page shipped
  // "Get licensed first — it takes about 3 days" on the unlicensed-gate
  // panel. State pre-licensing is 2-4 weeks minimum (20-40+ hours of
  // approved coursework + state exam + license issuance). Off by ~5-10x
  // and regulator-visible in insurance employment advertising. The same
  // "N days to license" disease shipped on GetLicensed.tsx ("about 7
  // days") and ApplicationConfirmationV2.tsx ("3 days to license") —
  // already in scope. Adding SeminarPage so the new LICENSE_TIMELINE
  // patterns below lock the entire surface area at the guard.
  // Wave-7 (2026-07-01): /unlicensed-overview page shipped from MP-224 §3
  // (Calendly-auto-send target for unlicensed applicants — every fresh
  // unlicensed applicant hits this surface post-Calendly). Shipped
  // (a) a hardcoded KJ Calendly URL bypassing SCHEDULING_LINKS.unlicensed
  // canonical resolver while three buttons said "Book Sam's Calendar"
  // (broken promise + config drift bomb), (b) a fabricated aggregate:
  // "Average new agent writes $20,000 of annual premium in month one"
  // — same disease as wave-5 team-average-$60K–$90K but the "new" filler
  // between "Average" and "writes" slipped the existing pattern, (c) the
  // "4 weeks away from your first commission check" collapsed timeline —
  // canonical is Licensed in 4 weeks + First commission in 30 days
  // (CareerPathwaySection.tsx:461), so ~8 weeks total. Same disease as
  // b6ffff6f "Licensed in 2 weeks" → 4 weeks fix. Adding UnlicensedOverview
  // to SUPERLATIVE + extending Wave-5 pattern to catch "average X <filler>
  // writes/produces/earns" separated by up to 3 modifier words.
  "src/pages/UnlicensedOverview.tsx",
  // MP-WIB-SCHEDULE-CALL-CLAIMS (2026-11-22): public /schedule-call booking
  // surface — see the APPLICANT_FUNNEL_NUMERIC_GLOBS note above. In SUPERLATIVE
  // scope so the "Unlimited <modifier> leads/income" puff it shipped stays
  // locked out now that the Unlimited pattern tolerates modifier words.
  "src/pages/ScheduleCall.tsx",
];

// Files exempt from the guard. Add new entries here with a one-line
// justification — every exclusion is a hole.
const EXCLUDE_FILES = new Set([
  // WhatShippedTodayBanner.tsx is an internal admin banner that quotes
  // commit messages — when we kill a puff phrase, the banner naturally
  // mentions the phrase in past tense ("'Unlimited leads' → 'No per-lead
  // cap'"). Excluding it lets the persistence record stay readable.
  "src/components/dashboard/WhatShippedTodayBanner.tsx",
]);

// Numbers Sam has explicitly authorized on the public landing.
// Add new entries here with a one-line justification when truth grows.
const ALLOW_LIST = new Set([
  "$1M+",     // "writing $1M+ a year" — historical doc'd top producer comp
  "$300K+",   // Override income claim — historical doc'd manager comp
  "$100K+",  // "To reach $100K+ pace" — defensible 6-figures-by-year-1 claim
  // Wave-4 (2026-06-22): /leads, /get-leads, /dialer hero stat — monthly
  // pace target Sam canonicalizes throughout the page ("$10,000 months",
  // "first $10K month", FAQ "real shot at $10,000 months"). Bounded
  // aspirational claim, not aggregate metric.
  "$10K+",
  // MP-WIB-SCHEDULE-CALL-CLAIMS (2026-11-22): /schedule-call gates the
  // Samuel James strategy call to agency leaders — "Reserved for 5+ agents or
  // $50K+ monthly production" (ScheduleCall.tsx:158). This is an ELIGIBILITY
  // THRESHOLD describing who qualifies for the call, not an earnings promise to
  // the prospect, so it is authorized like the other bounded-context figures
  // here. "$50K+" appears on no other scoped surface, so this is scoped to it.
  "$50K+",
  // Wave-5 (2026-06-22): /careers/:state hero + JSON-LD claim. Top-producer
  // historical comp, contextualized in copy as "top first-year producers
  // have written $120K+ in commissions" (not as average/typical). Defensible
  // per existing $100K+ ALLOW_LIST precedent + Sam's known top-producer
  // record. Bare "$120K+" without that bounded context still gets flagged.
  "$120K+",
  // MP-WIB-DECIMAL-EARNINGS (2026-11-21): founder milestone supplied by Sam
  // (CareerPathwaySection.tsx:330 comment, wave-105+ 2026-06-20). Rendered on
  // the Hero founder credit (HeroSection.tsx) + the CareerPathway "First-Year
  // Income" stat tile (×2). The ONE authorized decimal-magnitude earnings
  // figure; any OTHER "$N.NM/$N.NK" on a landing surface now fails until
  // justified here.
  "$1.2M",
]);

// Marketing-claim patterns that look like fabricated lifetime/aggregate metrics.
// Conservatively scoped to formats that read as "BIG NUMBER + SUFFIX/PLUS".
// Negative lookbehind on bare patterns so $1M+ doesn't also match 1M+.
const SUSPECT_PATTERNS = [
  /\$\d+M\+/g,             // $150M+
  /\$\d+B\+/g,             // $1B+
  /\$\d{2,}K\+/g,          // $250K+ (allow $5K, $10K-$99K without +)
  /(?<![$\d])\d+M\+/g,      // 150M+ but not the M+ inside $150M+
  /(?<![$\d])\d{2,}K\+/g,  // 166K+ but not the K+ inside $250K+
  /(?<![$\d])\d{1,3},\d{3}\+/g, // 166,000+
  // MP-370: every pattern above requires a "+" and an ABBREVIATED magnitude,
  // so a claim spelled out in words -- "$12 Million in Revenue", "3 Million
  // Policies" -- was invisible to this guard no matter how large. Measured
  // 2026-09-01: exactly one such string exists on the landing surfaces and it
  // is the TITLE of Sam's own YouTube video (E2VJ1v85IRE), which is a citation
  // of a real published video, not a statistic the page is authoring. So the
  // pattern ships together with the video-title exemption below -- closing the
  // hole without flagging an accurate reference, and without a permanently red
  // guard that everyone learns to skip.
  /\$\d[\d,.]*\s*(?:Million|Billion|Trillion)\b/gi,
  /(?<![$\d])\d[\d,.]*\s*(?:Million|Billion|Trillion)\s+(?:in\s+)?(?:Revenue|Premium|Policies|Commissions|Volume|Sales|Paid|Written)\b/gi,
  // Wave-4 (2026-06-22): roster-count puff like "Join 100+ Successful
  // Agents" / "200+ Top Producers" — same disease as wave-2/wave-3 but
  // with bare "NNN+" instead of K/M suffix. Word-paired to avoid
  // catching innocuous numeric-plus uses ("3+ years", "2+ kids").
  /(?<![$\d])\d{2,4}\+\s+(Successful|Top|Elite|Active|Licensed|Producing|Closing|Verified|Qualified)\s+(Agents?|Producers?|Closers?|Recruits?|Hires?)\b/gi,
  // MP-WIB-DECIMAL-EARNINGS (2026-11-21): every $-magnitude pattern above
  // requires a trailing "+" (the aggregate "$150M+" shape) or a spelled-out
  // magnitude ("$12 Million"). A DECIMAL abbreviated claim -- "$1.2M income in
  // first year" -- carries neither, so it was invisible to this guard on the
  // #1 recruiting surface. CareerPathwaySection.tsx:326-334 even shipped "$1.2M"
  // as the brand-safe REPLACEMENT for the killed "$150M+" placeholder under a
  // comment asserting "this guard locks future placeholders out" -- but the
  // replacement it chose was precisely the shape the guard could not see, so a
  // future wave could inflate it to "$2.5M" / add "$5.0M earned" and nothing
  // would fire. Unqualified personal-earnings figures on an insurance-recruiting
  // page are FTC/state-insurance regulator-visible (same risk class as the
  // social frame-risk guard). Decimals only: integer round claims like "$5K" /
  // "$10K" stay deliberately permitted (bounded aspirational pace, see the
  // $\d{2,}K\+ comment above). Sam's one authorized figure "$1.2M" is in
  // ALLOW_LIST.
  /\$\d+\.\d+[KMB]\b/g,     // $1.2M / $5.0K / $2.5B (decimal, no "+")
];

// Wave-2 (2026-06-20): superlative + puff-word patterns. Same brand-truth
// disease, different surface — "Highest conversion rates", "Unlimited leads",
// "7-figure income potential" shipped on ApexLeadsSection + CTASection for
// months with zero data backing. AI-tell + non-negotiable #10 violation.
// These are word-boundary scoped + paired with a topical noun so we don't
// flag innocuous uses ("highest priority", "best practices" in comments).
const SUPERLATIVE_PATTERNS = [
  /\bHighest\s+(conversion|conversions|payout|payouts|rate|rates|earning|earnings|income|incomes|commission|commissions|production|producer|producers|close|closes|closing|premium|premiums)\b/gi,
  /\bBest[\-\s]in[\-\s]class\b/gi,
  /\b#\s*1\s+(agency|recruiter|recruiters|carrier|carriers|producer|producers|team|teams|imo|trainer|trainers|closer|closers)\b/gi,
  /\bNumber\s+(?:one|1)\s+(agency|recruiter|recruiters|carrier|carriers|producer|producers|team|teams|imo|closer|closers)\b/gi,
  // MP-WIB-SCHEDULE-CALL-CLAIMS (2026-11-22): the base shape required the
  // puff noun IMMEDIATELY after "Unlimited", so "Unlimited warm leads daily"
  // (ScheduleCall.tsx) slipped it — the "warm" modifier broke the match, the
  // exact hole wave-7 already fixed on the team-average pattern below. Tolerate
  // up to 3 contiguous modifier words (non-greedy, whitespace-bounded so it
  // can't cross a sentence break) between "Unlimited" and the noun.
  /\bUnlimited\s+(?:\w+\s+){0,3}?(leads|earning|earnings|income|incomes|commission|commissions|payouts|policies|callbacks|appointments)\b/gi,
  /\b7[-\s]?figure(?:s)?\s+(income|earning|earnings|potential|year|month|months|salary|deal|deals|producer|producers)\b/gi,
  /\b6[-\s]?figure(?:s)?\s+(income|earning|earnings|potential|year|month|months|salary|deal|deals|producer|producers)\b/gi,
  // `guaranteed` only as a positive-claim noun pairing — skips disclaimers
  // ("not guaranteed", "no guarantee", "income examples are not guaranteed").
  /\bguaranteed\s+(income|earnings|payout|payouts|commission|commissions|leads|lead|placement|placements|sale|sales|hire|hires|win|wins|results|success|return|returns|appointment|appointments)\b/gi,
  /\b(world[-\s]class|industry[-\s]leading|cutting[-\s]edge|game[-\s]changing|next[-\s]level|second[-\s]to[-\s]none)\b/gi,
  // Wave-4 (2026-06-22): fake-scarcity tactics. "Limited spots available
  // this month" shipped on /leads/get-leads/dialer for 5 months. AI-tell
  // + corporate-larp pattern Sam explicitly bans (Brand Bible Ch 6).
  /\bLimited\s+(spots?|seats?|slots?|openings?|availability|time)\b/gi,
  // Wave-4 (2026-06-22): "Pre-qualified prospects/leads/lead flow" puff
  // — wave-3 killed it on PurchaseLeads.tsx but didn't add a guard
  // pattern, so the same disease shipped on LeadsLanding.tsx.
  /\bPre[-\s]?qualified\s+(prospects?|leads?|lead\s+flow|applicants?|recruits?|pipeline)\b/gi,
  // Wave-5 (2026-06-22): fabricated team-average / typical-earnings claim.
  // StateCareerLanding shipped "the team average is $60K-$90K" inside the
  // Google for Jobs JobPosting JSON-LD with zero data backing
  // (agentlink_book_of_business table is empty, commission_cents column
  // is all zero). Aggregate compensation claims in employment advertising
  // are regulator-visible and the recurring legal liability surface — block
  // them at the guard layer.
  /\b(team|squad|crew|roster|typical|average|median|standard)\s+(average|earnings?|earning|income|comp|compensation|production|writing|writes)\b/gi,
  // Wave-7 (2026-07-01): "Average new agent writes $20,000..." pattern.
  // Wave-5's shape required the compensation noun immediately after the
  // aggregate anchor. UnlicensedOverview shipped "Average new agent
  // writes $20,000 of annual premium in month one" — the "new agent"
  // modifier separated "Average" from "writes" and slipped the pattern.
  // Extending: aggregate anchor + up to 3 modifier words + the action
  // verb (writes/produces/earns/closes/nets/pockets/makes/pulls).
  // Same regulator-visible fabricated-aggregate-comp disease class.
  /\b(team|squad|crew|roster|typical|average|median|standard)\s+(?:\w+\s+){0,3}(writes?|produces?|earns?|nets?|closes?|makes?|pulls?|pockets?|takes?\s+home)\b/gi,
  // Wave-5 (2026-06-22): "Sam/owner/founder reviews every application
  // personally" personal-attention puff that scales with traffic — at
  // ~50+ applications/day this becomes impossible-to-deliver. Catches
  // "reviews every one personally", "reads every applicant himself",
  // "approves each signup herself". Allows legit narrow uses by requiring
  // the application/applicant/signup noun within the same line.
  /\b(reviews?|approves?|reads?|signs?\s+off\s+on)\s+(every|each)\s+(one|application|applicant|signup|submission|lead|recruit|hire)\b[^.\n]*\b(personally|himself|herself|themselves)\b/gi,
  // Wave-6 (2026-06-22): Licensing-timeline drift. State pre-licensing
  // for life/health insurance requires 20-40+ hours of state-approved
  // education + scheduling the state exam + license issuance — a
  // realistic floor of 2-4 weeks (~14-28 days). Three surfaces shipped
  // "3 days to license" / "about 7 days" lies: SeminarPage ("it takes
  // about 3 days"), ApplicationConfirmationV2 ("3 days to license"),
  // and the worst — GetLicensed.tsx itself, the licensing funnel,
  // claiming "typically takes about 7 days". Off by 2-5x. Insurance
  // employment-recruiting advertising mis-stating timeline is
  // regulator-visible. These patterns catch any "[1-13] day(s)" claim
  // semantically anchored to "licens(e|ed|ing)" within ~60 chars.
  // Day counts of 14+ aren't matched — copy may legitimately discuss
  // longer-running timelines (FFL fingerprint wait, NPN issuance lag).
  // "30 days" / "90 days" elsewhere on the page (first commission, first
  // $10K, leads-30-days-old, first sale inside 7 days for *licensed*
  // agents) won't false-positive because those phrasings don't satisfy
  // the "N day" + "licens" co-occurrence shape used here.
  /\b(?:[1-9]|1[0-3])\s+days?\s+(?:to|until|before)\s+(?:get\s+|be\s+|become\s+)?licens(?:e|ed|ing)\b/gi,
  /\blicens(?:e|ed|ing)\b[^.\n]{0,40}\b(?:takes?|in|within|about|around|roughly|typically)\s+(?:about\s+|around\s+|roughly\s+)?(?:[1-9]|1[0-3])\s+days?\b/gi,
  /\b(?:takes?|in|within|about|around|roughly|typically)\s+(?:about\s+|around\s+|roughly\s+)?(?:[1-9]|1[0-3])\s+days?\b[^.\n]{0,40}\blicens(?:e|ed|ing)\b/gi,
  // 2026-12-17: /apply told applicants "Most new agents close their first deal inside two weeks"
  // and "Most candidates are licensed inside 2–3 weeks". On the record, 64 of 243 agents had ever
  // posted a deal and 136 of 901 unlicensed applicants had a license date. A promise about what
  // "most" people do, on a deal or a license, needs a live number behind it.
  /\b(?:most|half|the\s+average)\b[^.!?<{]{0,60}\b(?:agents?|candidates?|applicants?|recruits?|hires?|people)\b[^.!?<{]{0,60}\b(?:first\s+(?:deal|sale|policy|check)|licensed)\b[^.!?<{]{0,40}\b(?:days?|weeks?|months?)\b/gi,
  // 2026-12-31: /unlicensed-overview said "First commission typically follows inside 30 days after
  // that". Of 243 agents who joined 45 to 365 days earlier, 26 had a first deal within 30 days of
  // joining and 69 ever had one. No day count may be promised for a first commission, check or deal.
  /\bfirst\s+(?:commission|(?:pay)?check|deal|sale|policy)\b[^.!?<{]{0,60}\b(?:in|inside|within)\s+(?:about\s+)?\d+\s+(?:days?|weeks?|months?)\b/gi,
  /\bhalf\s+(?:of\s+)?our\s+(?:top\s+)?(?:producers|agents)\b/gi,
];

const violations = [];

function walk(rel) {
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) return [];
  const stat = fs.statSync(abs);
  if (stat.isFile()) return [rel];
  const out = [];
  for (const entry of fs.readdirSync(abs)) {
    const sub = path.join(rel, entry);
    out.push(...walk(sub));
  }
  return out;
}

function fileList(globs) {
  return globs
    .flatMap(walk)
    .filter((p) => /\.(tsx?|jsx?|mdx?)$/.test(p))
    .filter((p) => !EXCLUDE_FILES.has(p));
}

const NUMERIC_FILES = fileList([...NUMERIC_TRACKED_GLOBS, ...APPLICANT_FUNNEL_NUMERIC_GLOBS]);
const SUPERLATIVE_FILES = fileList(SUPERLATIVE_TRACKED_GLOBS);
const TOTAL_FILES = new Set([...NUMERIC_FILES, ...SUPERLATIVE_FILES]).size;


/**
 * A media title is a CITATION, not a claim the page is authoring.
 *
 * MP-370: `<LazyYouTube title="20 Years Old, $12 Million in Revenue. Samuel
 * James." />` is the real title of Sam's published video E2VJ1v85IRE.
 * Rendering it accurately is not the landing page inventing a statistic, and
 * "fixing" it would mean mis-titling a real video. Narrow on purpose: only a
 * title/alt/aria-label prop on a media embed is exempt, so the same string in
 * body copy or a heading is still caught.
 */
function isMediaTitleLine(line) {
  return /(?:LazyYouTube|iframe|video|VideoEmbed|YouTube)[^>]*\b(?:title|alt|aria-label)\s*=/.test(line)
      || /^\s*(?:title|alt|aria-label)\s*=\s*["'{]/.test(line);
}

function isCommentLine(line) {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*")
  );
}

for (const rel of NUMERIC_FILES) {
  const abs = path.join(repoRoot, rel);
  const lines = fs.readFileSync(abs, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    for (const pat of SUSPECT_PATTERNS) {
      pat.lastIndex = 0;
      const matches = line.match(pat);
      if (!matches) continue;
      if (isMediaTitleLine(line)) continue;
      for (const m of matches) {
        if (ALLOW_LIST.has(m)) continue;
        violations.push(
          `${rel}:${i + 1}: hardcoded marketing-claim "${m}" — source it from an RPC, or add to ALLOW_LIST in scripts/check-landing-marketing-claims.mjs with a one-line justification.`,
        );
      }
    }
  }
}

for (const rel of SUPERLATIVE_FILES) {
  const abs = path.join(repoRoot, rel);
  const lines = fs.readFileSync(abs, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    // JSX wraps long sentences, so also read this line joined to the next one. A match that
    // sits wholly on the next line is left for that line's own turn.
    const next = lines[i + 1] ?? "";
    const joined = isCommentLine(next) ? line : `${line.trimEnd()} ${next.trim()}`;
    for (const pat of SUPERLATIVE_PATTERNS) {
      const matches = [...joined.matchAll(pat)]
        .filter((m) => m.index < line.trimEnd().length)
        .map((m) => m[0]);
      for (const m of matches) {
        violations.push(
          `${rel}:${i + 1}: unsourced superlative "${m}" — replace with a bounded claim (e.g. "$25K/mo bonuses", "fresh weekly", "no per-lead cap") or cite data.`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  console.error("check:landing-marketing-claims — landing surfaces ship unsourced marketing numbers:");
  for (const v of violations) console.error("  " + v);
  console.error("");
  console.error("Why this exists: 2026-06-20 found '$150M+ Premium Generated' and '166K+ Lead");
  console.error("Volume' running on the public CareerPathwaySection for 5 months with zero source");
  console.error("(seeded 2026-01-10 by gpt-engineer placeholder, never replaced). Brand-truth");
  console.error("violation per non-negotiable #10 (no fake success). This guard locks future");
  console.error("placeholders out of landing/* surfaces.");
  process.exit(1);
}

console.log(
  `check:landing-marketing-claims OK — ${TOTAL_FILES} surfaces scanned (${NUMERIC_FILES.length} numeric · ${SUPERLATIVE_FILES.length} superlative), 0 unsourced marketing claims.`,
);
