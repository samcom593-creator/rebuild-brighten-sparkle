import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resendSignInCode, SignInCodeError, verifySignInCode } from "@/lib/signInCode";

export interface PendingSignInCode {
  challengeId: string;
  sentTo: string | null;
  locationLabel: string | null;
  /** Too many codes were requested in 15 minutes. */
  rateLimited?: boolean;
}

interface Props {
  pending: PendingSignInCode;
  onVerified: () => void;
  onNewChallenge: (pending: PendingSignInCode) => void;
  onSignOut: () => void;
}

/** Shown instead of the workspace until this sign-in enters its emailed code. */
export function SignInCodeGate({ pending, onVerified, onNewChallenge, onSignOut }: Props) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(
    pending.rateLimited ? "Too many codes were sent. Wait 15 minutes, then tap Send a new code." : null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) { setMessage("Enter the 6-digit code from the email."); return; }
    setBusy(true); setMessage(null); setNotice(null);
    try {
      const result = await verifySignInCode(pending.challengeId, digits);
      if (result.status === "verified") { onVerified(); return; }
      if (result.status === "wrong_code") {
        setMessage(result.attemptsLeft ? `That code didn't match. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "try" : "tries"} left.` : "That code didn't match.");
      } else {
        setMessage("That code expired. Tap Send a new code.");
      }
      setCode("");
    } catch (e) {
      setMessage(e instanceof SignInCodeError ? e.message : "The code couldn't be checked. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true); setMessage(null); setNotice(null);
    try {
      const result = await resendSignInCode();
      if (result.status === "code_required") {
        onNewChallenge({ challengeId: result.challengeId, sentTo: result.sentTo, locationLabel: result.locationLabel });
        setNotice("A new code is on the way. Codes last 10 minutes.");
      } else if (result.status === "rate_limited") {
        setMessage("Too many codes were sent. Wait 15 minutes, then try again.");
      } else {
        onVerified();
      }
    } catch (e) {
      setMessage(e instanceof SignInCodeError ? e.message : "A new code couldn't be sent. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="grid min-h-svh place-items-center p-6">
      <section className="w-full max-w-sm space-y-5 rounded-xl border bg-card p-6 text-card-foreground" aria-labelledby="signin-code-title">
        <div className="space-y-2">
          <h1 id="signin-code-title" className="text-xl font-semibold">Check your email</h1>
          <p className="text-sm text-muted-foreground">
            This is a new device or location{pending.locationLabel ? ` (${pending.locationLabel})` : ""}. We sent a 6-digit
            code to {pending.sentTo ?? "your email"}. Enter it to open Galaxy.
          </p>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <label htmlFor="signin-code" className="sr-only">Sign-in code</label>
          <Input
            id="signin-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]*"
            maxLength={7}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="123456"
            className="text-center text-2xl tracking-[0.4em]"
            disabled={busy}
          />
          {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
          {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Checking…" : "Verify and continue"}</Button>
        </form>
        <div className="flex items-center justify-between text-sm">
          <Button type="button" variant="link" className="px-0" onClick={() => void resend()} disabled={busy}>Send a new code</Button>
          <Button type="button" variant="ghost" onClick={onSignOut} disabled={busy}>Sign out</Button>
        </div>
        <p className="text-xs text-muted-foreground">Didn&apos;t ask to sign in? Don&apos;t share the code. Change your password and tell Sam.</p>
      </section>
    </main>
  );
}
