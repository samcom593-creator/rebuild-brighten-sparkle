import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { ACCOUNT_SECURITY_PATH } from "@/lib/accountRecovery";

export function SignInEmailSettings() {
  const { user, session } = useAuth();
  const [newEmail, setNewEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [requestedEmail, setRequestedEmail] = useState("");

  if (!user) return null;
  const currentEmail = session?.user.email ?? user.email ?? "";

  async function requestChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const email = newEmail.trim().toLowerCase();
    if (!z.string().email().safeParse(email).success) {
      toast.error("Enter a valid email address.");
      return;
    }
    if (email === currentEmail.toLowerCase()) {
      toast.error("Enter a different email address.");
      return;
    }

    setPending(true);
    setRequestedEmail("");
    try {
      const { error } = await supabase.auth.updateUser(
        { email },
        { emailRedirectTo: new URL(ACCOUNT_SECURITY_PATH, window.location.origin).href },
      );
      if (error) throw error;
      setRequestedEmail(email);
      setNewEmail("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not request the email change.");
    } finally {
      setPending(false);
    }
  }

  return (
    <GlassCard className="p-5">
      <h2 className="text-sm font-semibold">Change sign-in email</h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        {currentEmail ? <>Current email <strong>{currentEmail}</strong></> : "No sign-in email is set."}
      </p>
      <form onSubmit={requestChange} className="mt-4 space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="new-sign-in-email">New email address</Label>
          <Input id="new-sign-in-email" type="email" autoComplete="email" required value={newEmail}
            onChange={(event) => setNewEmail(event.target.value)} disabled={pending} />
        </div>
        <Button type="submit" variant="outline" disabled={pending || !newEmail.trim()}>
          {pending ? "Requesting…" : "Request email change"}
        </Button>
      </form>
      <p className="mt-3 text-sm text-muted-foreground">
        Confirm the change from your inboxes. If you’ve lost access to your current email, contact your Galaxy admin.
      </p>
      {requestedEmail && requestedEmail !== currentEmail && (
        <p role="status" className="mt-3 break-words text-sm">
          Check {currentEmail ? <>both <strong>{currentEmail}</strong> and </> : null}
          <strong>{requestedEmail}</strong> for confirmation. Your sign-in email will update after you confirm.
        </p>
      )}
    </GlassCard>
  );
}
