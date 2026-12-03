import { useState } from "react";
import { AlertTriangle, BadgeCheck, Loader2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { looseSupabase } from "@/lib/looseSupabase";
import { cn } from "@/lib/utils";

/**
 * "Verify license": an admin records that they checked a recruit's NPN in the official registry.
 *
 * The click calls the existing fn_record_recruit_license_verification(p_application_id, p_npn)
 * (migration 20261130110000). On success the server, in one transaction:
 *   1. marks the application license verified, stamped with the time of the check;
 *   2. writes the registry-check record under the admin's login. That record, not the flag, is what
 *      releases contracting;
 *   3. runs the license handoff, which emails Sam a "License verified" alert and emails the recruit
 *      once: contracting links when they are an active hire whose login uses the application's
 *      email, otherwise an invitation to book a call with Sam (skipped when one is booked).
 * The function returns nothing, so the receipt shown here is read back from the application row.
 * The email queue is service-role only and is never claimed as sent from this screen.
 *
 * Nothing is marked verified in the browser: the caller refetches from the server in onRecorded.
 */

export type VerifyLicenseBlocker = "not_admin" | "not_licensed" | "already_verified" | "no_npn" | "bad_npn";

/**
 * Mirrors the server's own refusals so nobody is shown a button the server will refuse:
 * admin only, a licensed application, and an NPN of 1 to 10 digits saved on it.
 */
export function verifyLicenseBlocker(input: {
  isAdmin: boolean;
  licenseStatus: string | null | undefined;
  npn: string | null | undefined;
  verified: boolean | null | undefined;
}): VerifyLicenseBlocker | null {
  if (!input.isAdmin) return "not_admin";
  if (input.licenseStatus !== "licensed") return "not_licensed";
  if (input.verified === true) return "already_verified";
  const npn = (input.npn ?? "").trim();
  if (!npn) return "no_npn";
  if (!/^[0-9]{1,10}$/.test(npn)) return "bad_npn";
  return null;
}

interface ServerError {
  message?: string;
  code?: string;
}

/** Plain-English reading of each way the server can refuse, and of a failure that never reached it. */
export function describeVerifyLicenseError(error: unknown, npn: string): string {
  const raw = (error as ServerError | null) ?? {};
  const message = typeof raw.message === "string" ? raw.message : "";
  if (raw.code === "42501" || /admin license verification required/i.test(message)) {
    return "Galaxy refused this: only an admin can record a license verification. Nothing was changed.";
  }
  if (/invalid npn/i.test(message)) {
    return "Galaxy refused this: the NPN on file is not a number of 1 to 10 digits. Correct the NPN on the applicant's record, then try again. Nothing was changed.";
  }
  if (/application and npn must match/i.test(message)) {
    return `Galaxy refused this: NPN ${npn} is not saved on this exact application, or the application is no longer marked licensed. Correct the NPN on the applicant's record, then try again. Nothing was changed.`;
  }
  return `Galaxy did not confirm this verification${message ? ` (${message})` : ""}. It is not shown as verified. Trying again is safe: no email is sent twice.`;
}

type Phase =
  | { step: "confirm" }
  | { step: "saving" }
  | { step: "error"; message: string }
  | { step: "recorded"; verifiedAt: string | null }
  | { step: "unconfirmed" };

export interface VerifyLicenseActionProps {
  applicationId: string;
  /** Full name, for the dialog title. */
  name: string;
  firstName?: string | null;
  email?: string | null;
  /** The NPN exactly as stored on the application. It is sent unchanged, because the server matches it. */
  npn: string | null | undefined;
  licenseStatus: string | null | undefined;
  /** The server's current verified flag for this record. */
  verified: boolean | null | undefined;
  /** Runs once the server has confirmed the verification. Refetch here; never patch the list locally. */
  onRecorded: () => void;
  /** Show admins a short note when the license cannot be verified yet for lack of a usable NPN. */
  showNpnHint?: boolean;
  triggerClassName?: string;
}

export function VerifyLicenseAction({
  applicationId,
  name,
  firstName,
  email,
  npn,
  licenseStatus,
  verified,
  onRecorded,
  showNpnHint = false,
  triggerClassName,
}: VerifyLicenseActionProps) {
  const { isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ step: "confirm" });

  const blocker = verifyLicenseBlocker({ isAdmin, licenseStatus, npn, verified });
  const storedNpn = (npn ?? "").trim();
  const first = firstName?.trim() || name.trim().split(/\s+/)[0] || "this person";
  const recipient = email?.trim() || "";
  const saving = phase.step === "saving";
  const finished = phase.step === "recorded" || phase.step === "unconfirmed";

  async function recordVerification() {
    if (saving || finished || !storedNpn) return;
    setPhase({ step: "saving" });
    try {
      // No type argument on purpose: scripts/check-rpc-args.mjs reads `.rpc("name", {keys})` and cannot see
      // `.rpc<T>(`, so a generic here would hide this call from the guard that checks its argument names.
      const { error } = await looseSupabase.rpc("fn_record_recruit_license_verification", {
        p_application_id: applicationId,
        p_npn: storedNpn,
      });
      if (error) {
        setPhase({ step: "error", message: describeVerifyLicenseError(error, storedNpn) });
        return;
      }
    } catch (caught) {
      setPhase({ step: "error", message: describeVerifyLicenseError(caught, storedNpn) });
      return;
    }

    // The function returns nothing. Read the row back so the receipt states what the server holds.
    let verifiedAt: string | null = null;
    let confirmed = false;
    try {
      const { data, error } = await supabase
        .from("applications")
        .select("nipr_verified, nipr_verified_at")
        .eq("id", applicationId)
        .maybeSingle();
      if (!error && data?.nipr_verified === true) {
        confirmed = true;
        verifiedAt = data.nipr_verified_at ?? null;
      }
    } catch (caught) {
      console.error("[verify-license] read-back failed:", caught);
    }
    setPhase(confirmed ? { step: "recorded", verifiedAt } : { step: "unconfirmed" });
    onRecorded();
  }

  function handleOpenChange(next: boolean) {
    if (saving) return;
    setOpen(next);
    if (!next) setPhase({ step: "confirm" });
  }

  // The server refuses everyone but an admin, so nobody else is shown anything here.
  if (!isAdmin) return null;

  const trigger = blocker === null ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-cc-action="verify-license"
      className={cn(
        "h-10 gap-1.5 px-2.5 text-[12px] hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400 sm:h-9",
        triggerClassName,
      )}
      onClick={(event) => {
        event.stopPropagation();
        setPhase({ step: "confirm" });
        setOpen(true);
      }}
    >
      <BadgeCheck className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Verify license</span>
    </Button>
  ) : showNpnHint && (blocker === "no_npn" || blocker === "bad_npn") ? (
    <span className="text-xs text-muted-foreground">
      {blocker === "no_npn"
        ? "Add the NPN to verify this license."
        : "The NPN must be 1 to 10 digits before this license can be verified."}
    </span>
  ) : null;

  if (!trigger && !open) return null;

  return (
    <>
      {trigger}
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BadgeCheck className="h-4 w-4" />
              Verify {name}&rsquo;s license
            </DialogTitle>
            <DialogDescription>
              Look up NPN {storedNpn} at nipr.com or the state registry first. Confirm only if it shows an
              active life insurance license for this person.
            </DialogDescription>
          </DialogHeader>

          {!finished && (
            <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3 text-sm">
              <p className="font-semibold text-foreground">Confirming does three things</p>
              <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-muted-foreground">
                <li>Marks this application license verified, recorded under your login.</li>
                <li>Emails Sam a &ldquo;License verified&rdquo; alert.</li>
                {recipient ? (
                  <li>
                    Emails {first} at <span className="break-all font-medium text-foreground">{recipient}</span>,
                    unless that email already went out. If {first} is already an active Galaxy hire on this email,
                    it is the contracting email with the MGN Agent Hub and Galaxy contracting profile links. If{" "}
                    {first} is not on the team yet, it is an invitation to book a call with Sam (skipped when a call
                    is already booked), and the contracting email follows when you mark them hired.
                  </li>
                ) : (
                  <li>No email is on file for {first}, so nothing is sent to them.</li>
                )}
              </ul>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Galaxy sends no email at all for a record marked do not contact, closed out, or already contracted,
                and sends {first} nothing if they have not agreed to email or their address bounced.
              </p>
            </div>
          )}

          {phase.step === "error" && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{phase.message}</span>
            </div>
          )}

          {phase.step === "recorded" && (
            <div role="status" className="space-y-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
              <p className="font-semibold">
                Recorded. Galaxy shows this license verified
                {phase.verifiedAt ? ` as of ${format(new Date(phase.verifiedAt), "MMM d, h:mm a")}` : ""}.
              </p>
              <p>
                Galaxy queued the emails {first} qualifies for and the alert to Sam. The email queue is not visible
                from this screen, so this is not a delivery receipt.
              </p>
            </div>
          )}

          {phase.step === "unconfirmed" && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Galaxy accepted the verification, but this screen could not read it back. The list is refreshing.
                Check that {first} shows as verified before relying on it.
              </span>
            </div>
          )}

          <DialogFooter>
            {finished ? (
              <Button type="button" onClick={() => handleOpenChange(false)}>Done</Button>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={saving} onClick={() => handleOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="button" className="gap-2" disabled={saving} onClick={() => void recordVerification()}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />}
                  {phase.step === "error" ? "Try again" : "I checked the registry. Record it"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
