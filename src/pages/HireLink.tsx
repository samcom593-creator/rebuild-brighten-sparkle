import { LicensedHandoff } from "@/components/onboarding/AgentTrainingVideo";
/**
 * /hire/:token — MP-233 magic hire link.
 *
 * Public, token-gated. Prospect lands here after Sam pastes their link.
 * Name, phone, email, and an explicit license branch, one CTA — "Join APEX."
 *
 * On submit → POST /functions/v1/consume-invite-token → agent row created,
 * magic-login token minted, redirect to /magic-login?token=... (or /agent-hub).
 *
 * Anti-fake-success: never show success unless the edge fn returned ok:true.
 * Invalid/used/expired/revoked/superseded tokens render <InviteTokenInvalid />
 * — no form.
 *
 * §8 (2026-10-06): the offer shown here (comp, carrier exceptions, upline,
 * agency) is read from the invitation row by get_invite_token_prefill, never
 * from URL params, and it is the same row consume-invite-token applies at
 * acceptance. A recipient-restricted invitation locks the email field to the
 * address it was sent to; the server enforces the match either way.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Crown, Loader2, ArrowRight, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { maskUsPhoneInput } from "@/lib/phone";
import { toast } from "sonner";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { PublicLinkRetry } from "@/components/invitations/PublicLinkRetry";
import { checkPublicLink } from "@/lib/publicLinkDeadline";
import { resolveBrand } from "@/config/brand";
import {
  DEAD_LINK_CODES,
  acceptanceRefusalMessage,
  agencyLabel,
  deadLinkMessage,
} from "@/lib/invitationState";
import { MissingFields } from "@/components/invitations/MissingFields";
import { focusMissing, isNpn, missingHireFields } from "@/lib/inviteFormMissing";
import { npnLooksUnusual, UNUSUAL_NPN_NOTE } from "@/lib/npn";
import { track } from "@/lib/analytics";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePageTitle } from "@/hooks/usePageTitle";
import { US_STATES } from "@/lib/constants";
import ReleaseQuestion, { emptyRelease, releasePayload } from "@/components/contracting/ReleaseQuestion";
import { MGN_CONTRACTING_URL, safeMgnUrl } from "@/lib/contractingLinks";
import { readOrientation } from "@/lib/orientationProgress";
import { loginTokenFromRedirect, signInWithLoginToken } from "@/lib/magicLoginSession";
import {
  PostSubmitOnboardingVideo,
  type PostSubmitOnboardingVideoHandle,
} from "@/components/onboarding/PostSubmitOnboardingVideo";

interface Prefill {
  full_name?: string | null;
  phone?: string | null;
  email?: string | null;
  state?: string | null;
  license_status?: "licensed" | "unlicensed" | null;
  license_status_locked?: boolean | null;
}

interface OfferedTerms {
  comp_pct?: number | null;
  carrier_exceptions?: Array<{ carrier_name: string; pct: number }> | null;
  upline_name?: string | null;
  agency_key?: string | null;
}

interface PrefillResponse {
  ok: boolean;
  reason?: string;
  kind?: string;
  target_role?: string;
  expires_at?: string;
  prefill?: Prefill;
  offered_terms?: OfferedTerms | null;
  recipient?: { restricted?: boolean; email_hint?: string | null } | null;
}

const BRAND = resolveBrand();

// The shared mask drops a typed or autofilled country code before it counts ten digits (see @/lib/phone).
const maskPhone = maskUsPhoneInput;

export default function HireLink() {
  usePageTitle("Activate your Galaxy account");
  const { token } = useParams<{ token: string }>();
  const nav = useNavigate();

  const [loadingPrefill, setLoadingPrefill] = useState(true);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [offeredTerms, setOfferedTerms] = useState<OfferedTerms | null>(null);
  const [recipientLocked, setRecipientLocked] = useState(false);

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [nipr, setNipr] = useState("");
  // WP5 (2026-11-10): a licensed hire who cannot find their NPN right now says why instead of being turned away.
  // consume-invite-token records the reason on the agent; the hire clock keeps showing "NPN missing" until one is on file.
  const [npnMissingReason, setNpnMissingReason] = useState("");
  const [npnConfirmed, setNpnConfirmed] = useState(false);
  // MP-MONDAY-ROLLCALL (2026-11-22): the link never asked a licensed hire which state they are licensed in, so the
  // starter-pack grant had no state to pick leads from and skipped every hire-link hire (3 of 3 that week).
  const [licenseState, setLicenseState] = useState("");
  const [release, setRelease] = useState(emptyRelease);
  const [licensedHire, setLicensedHire] = useState<boolean | null>(null);
  const [lockedLicenseStatus, setLockedLicenseStatus] = useState<"licensed" | "unlicensed" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [licensedDestination, setLicensedDestination] = useState<string | null>(null);
  const onboardingPlayerRef = useRef<PostSubmitOnboardingVideoHandle>(null);

  useEffect(() => {
    let cancelled = false;
    setInvalid(null);
    setLoadingPrefill(true);
    async function load() {
      if (!token) {
        setInvalid("missing_token");
        setLoadingPrefill(false);
        return;
      }
      try {
        const { data, error } = await checkPublicLink(signal => supabase
          .rpc("get_invite_token_prefill", { p_token: token }).abortSignal(signal));
        if (cancelled) return;
        if (error) {
          setInvalid("lookup_failed");
          setLoadingPrefill(false);
          return;
        }
        const resp = (data ?? {}) as unknown as PrefillResponse;
        if (!resp.ok) {
          setInvalid(resp.reason ?? "invalid_or_used");
          setLoadingPrefill(false);
          return;
        }
        const pf = resp.prefill ?? {};
        if (pf.full_name) setFullName(pf.full_name);
        if (pf.phone) setPhone(maskPhone(pf.phone));
        if (pf.email) setEmail(pf.email);
        if (pf.license_status_locked && (pf.license_status === "licensed" || pf.license_status === "unlicensed")) {
          setLockedLicenseStatus(pf.license_status);
          setLicensedHire(pf.license_status === "licensed");
        } else if (resp.target_role === "hired_licensed") {
          setLicensedHire(true);
        }
        if (resp.expires_at) setExpiresAt(resp.expires_at);
        setOfferedTerms(resp.offered_terms ?? null);
        setRecipientLocked(resp.recipient?.restricted === true && !!pf.email);
        setLoadingPrefill(false);
      } catch {
        if (!cancelled) {
          setInvalid("lookup_failed");
          setLoadingPrefill(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [token, lookupAttempt]);

  // The button always works: pressing it early says what is left and goes there (see inviteFormMissing).
  const missing = useMemo(
    () => missingHireFields({ fullName, phone, email, licensed: licensedHire, nipr, npnMissingReason, npnConfirmed, licenseState, release }),
    [fullName, phone, email, licensedHire, nipr, npnMissingReason, npnConfirmed, licenseState, release],
  );
  const [showMissing, setShowMissing] = useState(false);
  const startedRef = useRef(false);

  function noteStarted() {
    if (startedRef.current) return;
    startedRef.current = true;
    track("invite_form_started", { kind: "hire", licensed: licensedHire });
  }

  function finishHire(destination: string) {
    const hub = safeMgnUrl(destination);
    if (hub) window.location.assign(hub);
    else nav(destination);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || submitting) return;
    if (missing.length) {
      setShowMissing(true);
      track("invite_form_blocked", { kind: "hire", licensed: licensedHire, fields: missing.map(field => field.key) });
      focusMissing(missing[0]);
      return;
    }
    const onboardingPrepared = licensedHire !== true && (onboardingPlayerRef.current?.prepare() ?? false);
    setSubmitting(true);
    try {
      const { data, error } = await supabase.functions.invoke(
        "consume-invite-token",
        {
          body: {
            token,
            full_name: fullName.trim(),
            phone: phone.replace(/\D+/g, ""),
            email: email.trim().toLowerCase(),
            ...(licensedHire ? releasePayload(release) : {}),
            nipr_number: nipr.trim() || undefined,
            npn_missing_reason: npnMissingReason.trim() || undefined,
            licensed: licensedHire === true,
            state: licensedHire === true && licenseState ? licenseState : undefined,
          },
        },
      );
      if (error) {
        // supabase-js wraps a non-2xx in FunctionsHttpError whose `context` is
        // the raw Response — its body is a stream, not a string, so the old
        // JSON.parse(context.body) never parsed and EVERY refusal rendered as
        // "Edge Function returned a non-2xx status code" (Cari, 2026-09-04:
        // four identity_conflict 409s shown as that sentence). Read the body.
        let parsed: { error?: string; email_hint?: string } | null = null;
        const ctx = (error as { context?: Response })?.context;
        if (ctx && typeof ctx.json === "function") {
          try {
            parsed = (await ctx.clone().json()) as { error?: string; email_hint?: string };
          } catch { // empty-catch-allow:jsonparse-fallback
            parsed = null;
          }
        }
        const code = parsed?.error ?? error.message ?? "unknown_error";
        track("invite_form_refused", { kind: "hire", licensed: licensedHire, code: parsed?.error ?? "no_reply" });
        if (DEAD_LINK_CODES.has(code)) {
          setInvalid(code);
        } else {
          if (code === "carrier_release_answer_required") {
            setLicensedHire(true);
            setLockedLicenseStatus("licensed");
          }
          toast.error(acceptanceRefusalMessage(code, parsed?.email_hint));
        }
        if (onboardingPrepared) await onboardingPlayerRef.current?.cancel();
        setSubmitting(false);
        return;
      }
      if (!data?.ok) {
        toast.error("Activation failed. Ask Sam for a fresh link.");
        if (onboardingPrepared) await onboardingPlayerRef.current?.cancel();
        setSubmitting(false);
        return;
      }
      toast.success("You're in. Welcome to Galaxy.");
      const redirect = (data as { redirect_url?: string })?.redirect_url;
      // /agent-hub does not exist — a just-hired agent was landing on the
      // NotFound catch-all right after "You're in." Send them to the real
      // agent home (or /agent-login if the session isn't established yet).
      let nextUrl = redirect || "/agent-portal?welcome=1";
      // MP-HIRE-RESUME: sign in NOW, before the video. The login used to ride
      // the URL we navigate to after the video ends, so closing the video lost
      // it for good (Danon Turner, 2026-11-10). If this fails, nextUrl stays
      // /magic-login?token=… and that page retries.
      const loginToken = loginTokenFromRedirect(redirect);
      const signedIn = !!loginToken && await signInWithLoginToken(loginToken);
      if (signedIn) {
        nextUrl = "/agent-portal?welcome=1";
      }
      if (data.license_path === "licensed") {
        const hub = safeMgnUrl(data.mgn_url) ?? MGN_CONTRACTING_URL;
        nextUrl = loginToken && nextUrl === redirect ? `${nextUrl}&mgn=${encodeURIComponent(hub)}` : hub;
        if (onboardingPrepared) await onboardingPlayerRef.current?.cancel();
        setLicensedDestination(nextUrl);
        return;
      }
      if (signedIn && onboardingPrepared) {
        // A signed-in hire can start the saved licensing pair immediately.
        const orientation = await readOrientation().catch(() => null); // empty-catch-allow:public-welcome-fallback; workspace still checks saved progress
        if (orientation?.track === "unlicensed" && orientation.film) {
          await onboardingPlayerRef.current?.cancel();
          finishHire(nextUrl);
          return;
        }
      }
      if (onboardingPrepared) {
        await onboardingPlayerRef.current?.start(nextUrl);
      } else {
        finishHire(nextUrl);
      }
    } catch (err) {
      console.error("consume-invite-token failed", err);
      toast.error("Network hiccup. Try again in a moment.");
      if (onboardingPrepared) await onboardingPlayerRef.current?.cancel();
      setSubmitting(false);
    }
  }

  if (loadingPrefill) {
    return <PageSkeleton fullScreen />;
  }

  const offerComp = offeredTerms?.comp_pct;
  const offerExceptions = offeredTerms?.carrier_exceptions ?? [];
  const showOffer = offerComp != null || offerExceptions.length > 0 || !!offeredTerms?.upline_name;

  if (licensedDestination) {
    return <main className="mx-auto max-w-2xl px-4 py-10"><LicensedHandoff agentEmail={email} onContinue={() => finishHire(licensedDestination)} /></main>;
  }
  if (invalid === "invite_already_used" && token) {
    return <ActivatedLinkResume token={token} />;
  }
  if (invalid === "lookup_failed") return <PublicLinkRetry onRetry={() => setLookupAttempt(attempt => attempt + 1)} />;
  if (invalid) {
    return <InviteTokenInvalid reason={invalid} />;
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10 bg-background">
      <PostSubmitOnboardingVideo
        ref={onboardingPlayerRef}
        onFinished={finishHire}
      />
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="w-full max-w-md"
      >
        <div className="flex flex-col items-center mb-6">
          <Crown className="h-10 w-10 text-primary mb-3" />
          <h1 className="text-2xl font-bold text-center tracking-tight">
            You're in. Activate your Galaxy account.
          </h1>
          <p className="text-sm text-muted-foreground text-center mt-2">
            Confirm your info — your manager will reach out.
          </p>
        </div>

        {showOffer && (
          <section
            aria-label="Your offer"
            className="mb-4 rounded-lg border border-border bg-card p-4"
            data-testid="hire-offered-terms"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your offer</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {offerComp != null && (
                <>
                  <dt className="text-muted-foreground">Comp level</dt>
                  <dd className="font-semibold text-foreground">{Number(offerComp)}%</dd>
                </>
              )}
              {offeredTerms?.upline_name && (
                <>
                  <dt className="text-muted-foreground">Upline</dt>
                  <dd className="text-foreground">{offeredTerms.upline_name}</dd>
                </>
              )}
              {offeredTerms?.agency_key && (
                <>
                  <dt className="text-muted-foreground">Agency</dt>
                  <dd className="text-foreground">{agencyLabel(offeredTerms.agency_key, BRAND.legalName)}</dd>
                </>
              )}
              {offerExceptions.map((ex) => (
                <div key={ex.carrier_name} className="col-span-2 flex justify-between">
                  <dt className="text-muted-foreground">{ex.carrier_name}</dt>
                  <dd className="text-foreground">{Number(ex.pct)}%</dd>
                </div>
              ))}
            </dl>
            {offerComp != null && (
              <p className="mt-2 text-[12px] text-muted-foreground">
                Offered level. Each carrier confirms your final contract level during contracting.
              </p>
            )}
          </section>
        )}

        <GlassCard className="p-6">
          <form noValidate onSubmit={onSubmit} onChange={noteStarted} className="space-y-4">
            <div>
              <Label htmlFor="hire-name" className="text-xs uppercase tracking-wide">
                Full name
              </Label>
              <Input
                id="hire-name"
                autoComplete="name"
                autoFocus
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="First Last"
                className="mt-1 h-11 text-base"
              />
            </div>

            <div>
              <Label htmlFor="hire-phone" className="text-xs uppercase tracking-wide">
                Phone
              </Label>
              <Input
                id="hire-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(maskPhone(e.target.value))}
                placeholder="(555) 123-4567"
                className="mt-1 h-11 text-base"
              />
            </div>

            <div>
              <Label htmlFor="hire-email" className="text-xs uppercase tracking-wide">
                Email
              </Label>
              <Input
                id="hire-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                readOnly={recipientLocked}
                aria-describedby={recipientLocked ? "hire-email-locked" : undefined}
                placeholder="you@example.com"
                className="mt-1 h-11 text-base"
              />
              {recipientLocked && (
                <p id="hire-email-locked" className="mt-1 text-[12px] text-muted-foreground">
                  This invitation is for this address only.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wide">
                License path <span className="text-rose-400">*</span>
              </Label>
              {lockedLicenseStatus ? (
                <div className="rounded-lg border border-primary/40 bg-primary/10 p-3" data-testid="hire-license-path-locked">
                  <span className="block text-sm font-semibold">
                    {lockedLicenseStatus === "licensed" ? "Licensed agent" : "Unlicensed recruit"}
                  </span>
                  <span className="mt-0.5 block text-[12px] text-muted-foreground">
                    {lockedLicenseStatus === "licensed"
                      ? "Your licensed profile follows the fast-track contracting path."
                      : "Your manager selected the course → exam → fingerprints roadmap."}
                  </span>
                </div>
              ) : (
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="License status">
                <button
                  type="button"
                  onClick={() => setLicensedHire(true)}
                  aria-pressed={licensedHire === true}
                  data-testid="hire-licensed"
                  className={`rounded-lg border p-3 text-left transition-colors ${licensedHire === true ? "border-primary bg-primary/10" : "border-border hover:bg-muted/40"}`}
                >
                  <span className="block text-sm font-semibold">Yes, licensed</span>
                  <span className="mt-0.5 block text-[12px] text-muted-foreground">Start contracting now</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setLicensedHire(false); setNipr(""); setNpnMissingReason(""); }}
                  aria-pressed={licensedHire === false}
                  data-testid="hire-unlicensed"
                  className={`rounded-lg border p-3 text-left transition-colors ${licensedHire === false ? "border-primary bg-primary/10" : "border-border hover:bg-muted/40"}`}
                >
                  <span className="block text-sm font-semibold">Not yet</span>
                  <span className="mt-0.5 block text-[12px] text-muted-foreground">Start licensing roadmap</span>
                </button>
              </div>
              )}
            </div>

            {licensedHire === true && (
              <div>
                <Label htmlFor="hire-npn" className="text-xs uppercase tracking-wide">
                  NPN <span className="text-rose-400">*</span>
                </Label>
                <Input
                  id="hire-npn"
                  inputMode="numeric"
                  value={nipr}
                  onChange={(e) => { setNipr(e.target.value); setNpnConfirmed(false); }}
                  aria-describedby={npnLooksUnusual(nipr) ? "hire-npn-check" : undefined}
                  placeholder="National Producer Number"
                  className="mt-1 h-11 text-base"
                />
                <p className="mt-1 text-[12px] text-muted-foreground">
                  Required. Look yours up free at nipr.com. Your contracting starts from your profile once you are signed in.
                </p>
                {npnLooksUnusual(nipr) && (
                  <div className="mt-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3" data-testid="hire-npn-unusual">
                    <p id="hire-npn-check" role="status" className="text-sm text-foreground">{UNUSUAL_NPN_NOTE}</p>
                    <label className="mt-2 flex min-h-11 items-center gap-3 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={npnConfirmed}
                        onChange={(e) => setNpnConfirmed(e.target.checked)}
                        className="h-5 w-5 shrink-0 accent-primary"
                      />
                      I checked. This is my NPN.
                    </label>
                  </div>
                )}
                {!isNpn(nipr) && (
                  <div className="mt-2">
                    <Label htmlFor="hire-npn-missing" className="text-[12px] font-normal text-muted-foreground">
                      Can&apos;t find it right now? Tell us why and you can still finish.
                    </Label>
                    <Input
                      id="hire-npn-missing"
                      value={npnMissingReason}
                      onChange={(e) => setNpnMissingReason(e.target.value)}
                      placeholder="e.g. will send it after the call"
                      maxLength={300}
                      className="mt-1 h-11 text-base"
                    />
                  </div>
                )}
              </div>
            )}

            {licensedHire === true && (
              <div>
                <Label htmlFor="hire-license-state" className="text-xs uppercase tracking-wide">
                  State you are licensed in <span className="text-rose-400">*</span>
                </Label>
                <select
                  id="hire-license-state"
                  data-testid="hire-license-state"
                  value={licenseState}
                  onChange={(e) => setLicenseState(e.target.value)}
                  className="mt-1 h-11 w-full rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]"
                >
                  <option value="">Choose your state</option>
                  {US_STATES.map((st) => (
                    <option key={st.value} value={st.value}>{st.label}</option>
                  ))}
                </select>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  Your home state. Your first leads are matched to it.
                </p>
              </div>
            )}

            {licensedHire === true && <div id="hire-release"><ReleaseQuestion value={release} onChange={setRelease} /></div>}
            {showMissing && <MissingFields fields={missing} />}
            <GradientButton
              type="submit"
              disabled={submitting}
              className="w-full h-12 text-base"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  Activating…
                </>
              ) : (
                <>
                  Join Galaxy
                  <ArrowRight className="h-4 w-4 ml-2" />
                </>
              )}
            </GradientButton>

            <div className="flex items-center justify-center gap-1.5 pt-1 text-[12px] text-muted-foreground">
              <ShieldCheck className="h-3 w-3" />
              <span>
                One-use link
                {expiresAt ? ` · expires ${new Date(expiresAt).toLocaleDateString()}` : ""}
              </span>
            </div>
          </form>
        </GlassCard>
      </motion.div>
    </div>
  );
}

type ResumeReply = { ok?: boolean; login_token?: string; reason?: string; email_hint?: string | null };
// invite_resume_login is newer than the generated types; .bind keeps `this`
// (check:detached-supabase) and the reply is narrowed below.
const resumeRpc = supabase.rpc.bind(supabase) as unknown as (
  fn: "invite_resume_login",
  args: { p_token: string; p_email: string },
) => Promise<{ data: ResumeReply | null; error: { message?: string } | null }>;

/**
 * MP-HIRE-RESUME (2026-11-10): an ACCEPTED hire link is not a dead link for the
 * person who accepted it. The old screen told an activated hire to "ask for a
 * fresh link" while their account sat there with no way in (/agent-login wants
 * a password a link hire never set). Confirming the email the link was accepted
 * with hands back the activation's own login — server rules in
 * invite_resume_login (never signed in, under 7 days, not banned).
 */
function ActivatedLinkResume({ token }: { token: string }) {
  const nav = useNavigate();
  const [hasSession, setHasSession] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; showLogin: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    supabase.auth
      .getSession()
      .then(({ data }) => { if (!cancelled) setHasSession(!!data.session); })
      .catch(() => { if (!cancelled) setHasSession(false); });
    return () => { cancelled = true; };
  }, []);

  async function onResume(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return;
    setBusy(true);
    setProblem(null);
    const { data, error } = await resumeRpc("invite_resume_login", { p_token: token, p_email: email.trim() });
    if (!error && data?.ok && data.login_token) {
      nav(`/magic-login?token=${encodeURIComponent(data.login_token)}`, { replace: true });
      return;
    }
    setBusy(false);
    const reason = data?.reason ?? "lookup_failed";
    if (reason === "email_mismatch") {
      setProblem({
        text: `That isn't the email this link was activated with${data?.email_hint ? ` (${data.email_hint})` : ""}.`,
        showLogin: false,
      });
    } else if (reason === "already_signed_in") {
      setProblem({ text: "This account has already signed in before. Use the normal sign-in.", showLogin: true });
    } else {
      setProblem({
        text: "We couldn't sign you in from this link. Ask whoever invited you to resend your login.",
        showLogin: true,
      });
    }
  }

  if (hasSession === null) return <PageSkeleton fullScreen />;

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-background">
      <div className="w-full max-w-sm text-center" data-testid="hire-link-resume">
        <Crown className="h-10 w-10 text-primary mx-auto mb-4" />
        <h1 className="text-xl font-bold mb-2">You already activated this link.</h1>
        {hasSession ? (
          <>
            <p className="text-sm text-muted-foreground mb-6">You're signed in on this phone.</p>
            <GradientButton type="button" className="w-full" onClick={() => nav("/agent-portal?welcome=1")}>
              Go to your portal <ArrowRight className="ml-2 h-4 w-4" />
            </GradientButton>
          </>
        ) : (
          <form onSubmit={onResume} className="text-left">
            <p className="text-sm text-muted-foreground mb-6 text-center">
              Enter the email you signed up with and we'll sign you in.
            </p>
            <Label htmlFor="resume-email">Email</Label>
            <Input
              id="resume-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 mb-4"
            />
            {problem && (
              <p className="text-sm text-destructive mb-4" role="alert">
                {problem.text}
              </p>
            )}
            <GradientButton type="submit" className="w-full" disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Sign me in <ArrowRight className="ml-2 h-4 w-4" /></>}
            </GradientButton>
            {problem?.showLogin && (
              <button
                type="button"
                onClick={() => nav("/agent-login")}
                className="mt-4 w-full text-sm text-primary underline underline-offset-4"
              >
                Go to sign-in
              </button>
            )}
          </form>
        )}
      </div>
    </div>
  );
}

function InviteTokenInvalid({ reason }: { reason: string }) {
  const message = deadLinkMessage(reason);

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-background">
      <div className="max-w-sm text-center">
        <Crown className="h-10 w-10 text-primary mx-auto mb-4 opacity-60" />
        <h1 className="text-xl font-bold mb-2">{message}</h1>
        <p className="text-sm text-muted-foreground">
          Ask whoever invited you for a fresh link and try again.
        </p>
      </div>
    </div>
  );
}
