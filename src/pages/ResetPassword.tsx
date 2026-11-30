import { useEffect, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Crown, Lock, Loader2, CheckCircle2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { usePageTitle } from "@/hooks/usePageTitle";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { clearPasswordRecovery, getPasswordRecoveryUser, subscribePasswordRecovery } from "@/lib/passwordRecoverySession";

// PL-014 — destination for the magic-link in Supabase's password-reset email.
// The SDK consumes and verifies the recovery fragment before the form opens.
export default function ResetPassword() {
  usePageTitle("Reset password · Galaxy Financial");
  const navigate = useNavigate();
  const recoveryUserId = useSyncExternalStore(subscribePasswordRecovery, getPasswordRecoveryUser);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (recoveryUserId || done) return;
    const timeout = setTimeout(() => setLinkInvalid(true), 5000);
    return () => clearTimeout(timeout);
  }, [recoveryUserId, done]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // 8, matching Settings > Security. Sign-in still accepts 6 so older
    // passwords keep working; only a NEW password has to meet the bar.
    if (password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (password !== confirm) { toast.error("Passwords don't match"); return; }
    setSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!recoveryUserId || session?.user.id !== recoveryUserId || getPasswordRecoveryUser() !== recoveryUserId) {
        clearPasswordRecovery();
        setLinkInvalid(true);
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setDone(true);
      clearPasswordRecovery();
      toast.success("Password updated");
      setTimeout(() => navigate("/login", { replace: true }), 1500);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update password");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center px-4 py-8 relative bg-background text-foreground">
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className="w-full max-w-md relative z-10"
      >
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-4 mb-6">
            <span className="relative h-12 w-12 rounded-md flex items-center justify-center bg-white dark:bg-card border border-primary/40  ">
              <Crown className="h-6 w-6 text-primary" />
            </span>
            <div className="flex flex-col items-start leading-none">
              <span className="text-2xl font-bold brand-gradient tracking-wider">Galaxy</span>
              <span className="text-[11px] uppercase tracking-[0.3em] text-muted-foreground mt-1">Financial</span>
            </div>
          </div>
          <h1
            className="font-extrabold mb-3 brand-gradient leading-tight tracking-tight"
            // 2026-08-06: teal glow behind the gold wordmark, twin of Login.tsx.
            style={{ fontSize: "clamp(2rem, 7vw, 3.5rem)", filter: "drop-shadow(0 0 30px hsl(var(--primary) / 0.35))" }}
          >
            Set new password
          </h1>
          <p className="text-muted-foreground">Choose something only you would type.</p>
        </div>

        <GlassCard className="p-4 sm:p-8">
          {linkInvalid && !recoveryUserId && !done ? (
            <div className="text-center space-y-4">
              <p className="text-sm text-destructive">
                This reset link is invalid or expired. Request a new one from the login page.
              </p>
              <GradientButton type="button" className="w-full" onClick={() => navigate("/login")}>
                Back to sign in
              </GradientButton>
            </div>
          ) : done ? (
            <div className="text-center space-y-4">
              <CheckCircle2 className="h-12 w-12 text-primary mx-auto" />
              <p className="text-sm">Password updated. Redirecting to sign in…</p>
            </div>
          ) : !recoveryUserId ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="pl-10 bg-input"
                    minLength={8}
                    autoFocus
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm password</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder="••••••••"
                    className="pl-10 bg-input"
                    minLength={8}
                  />
                </div>
              </div>
              <GradientButton type="submit" className="w-full" disabled={submitting}>
                {submitting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Update password
              </GradientButton>
            </form>
          )}
        </GlassCard>
      </motion.div>
    </div>
  );
}
