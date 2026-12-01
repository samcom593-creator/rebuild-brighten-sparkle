import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import "./login-entry.css";
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { usePageTitle } from "@/hooks/usePageTitle";
import { motion } from "framer-motion";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Mail, Lock, Loader2, Phone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useSoundEffects } from "@/hooks/useSoundEffects";
import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";
import { homeForRoles } from "@/lib/homeForRoles";
import { readLoginReturn, type LoginReturnLocation } from "@/lib/loginReturn";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { requestPasswordReset } from "@/lib/accountRecovery";

const agentReturnPaths = new Set([
  "/dashboard", "/agent-portal", "/dashboard/my-leads", "/dashboard/agent-pipeline",
  "/dashboard/production", "/dashboard/training", "/dashboard/training/library",
  "/dashboard/training/sales-course", "/dashboard/help", "/dashboard/client-service",
  "/dashboard/settings", CONTRACTING_PROFILE_PATH,
]);

const loginSchema = z.object({
  email: z.string().email("Valid email is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

type LoginFormData = z.infer<typeof loginSchema>;

export default function Login() {
  usePageTitle("Sign in · Galaxy Financial");
  const navigate = useNavigate();
  const location = useLocation();
  // Return to the page the visitor was trying to open (ProtectedRoute passes it as state.from),
  // instead of always dumping them on /dashboard. Only honor a safe internal path.
  const returnTo = readLoginReturn((location.state as { from?: LoginReturnLocation } | null)?.from);
  const passwordRequest = useRef(false);

  const destinationFor = async (userId: string, fallback: string) => {
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId);
    const home = homeForRoles((roles ?? []).map(role => role.role as string), fallback);
    if (home === "admin/recovery-queue" || home === "va-team") return `/${home}`;
    const isStaffHome = home === "dashboard" && roles?.some(role => role.role === "admin" || role.role === "manager");
    if (returnTo && (isStaffHome || agentReturnPaths.has(returnTo.pathname))) return returnTo.href;
    return `/${home}`;
  };
  const [isLoading, setIsLoading] = useState(false);
  const { playSound } = useSoundEffects();
  const [showPhoneLogin, setShowPhoneLogin] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [phoneLoading, setPhoneLoading] = useState(false);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  });
  const watchedEmail = watch("email");
  const [recoveryOpen, setRecoveryOpen] = useState(() => new URLSearchParams(location.search).get("recover") === "1");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryError, setRecoveryError] = useState("");
  const [resetRequested, setResetRequested] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [linkLoading, setLinkLoading] = useState(false);

  const onSubmit = async (data: LoginFormData) => {
    if (passwordRequest.current) return;
    passwordRequest.current = true;
    setIsLoading(true);

    try {
      const { data: signedIn, error } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });
      if (error) throw error;
      const user = signedIn?.user;
      if (!user || !signedIn.session) throw new Error("We couldn't start your session. Please sign in again.");

      if (data.password === "123456") {
        const { data: agent } = await supabase.from("agents")
          .select("portal_password_set").eq("user_id", user.id).maybeSingle();
        if (agent && !agent.portal_password_set) {
          navigate("/dashboard/settings?force_password_change=true");
          return;
        }
      }

      const destination = await destinationFor(user.id, "agent-portal");
      playSound("success");
      toast.success("Welcome back!");
      navigate(destination);
    } catch (error: any) {
      console.error("Login error:", error);
      playSound("error");
      // "Invalid login credentials" for 4 seconds told a locked-out owner
      // nothing about what to do next. Say what it means and where the fix is.
      if (error?.code === "invalid_credentials" || /invalid login credentials/i.test(error?.message ?? "")) {
        toast.error("That email and password don't match. Tap “Forgot password?” below to set a new one.", { duration: 10000 });
      } else {
        toast.error(error.message || "Failed to sign in");
      }
    } finally {
      passwordRequest.current = false;
      setIsLoading(false);
    }
  };

  // PL-014: shared phone normalizer + length guard (was duplicated, no validation)
  const normalizePhone = (raw: string): { ok: boolean; phone: string; reason?: string } => {
    const digitsOnly = raw.replace(/\D/g, "");
    if (digitsOnly.length < 10) {
      return { ok: false, phone: "", reason: "Phone number is too short (need 10+ digits)" };
    }
    if (digitsOnly.length === 10) return { ok: true, phone: `+1${digitsOnly}` };
    if (digitsOnly.length === 11 && digitsOnly.startsWith("1")) return { ok: true, phone: `+${digitsOnly}` };
    if (raw.trim().startsWith("+")) return { ok: true, phone: raw.trim() };
    if (digitsOnly.length >= 11) return { ok: true, phone: `+${digitsOnly}` };
    return { ok: false, phone: "", reason: "Could not normalize to E.164 format" };
  };

  const handleSendOtp = async () => {
    if (!phoneNumber.trim()) {
      toast.error("Please enter your phone number");
      return;
    }
    const norm = normalizePhone(phoneNumber);
    if (!norm.ok) {
      toast.error(norm.reason || "Invalid phone number");
      return;
    }

    setPhoneLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({ phone: norm.phone });

      if (error) {
        // PL-014: phone provider disabled is the most likely failure mode (no Twilio config in Supabase Auth).
        // Surface a clear, action-oriented message + give email as the always-on fallback.
        const msg = error.message?.toLowerCase() ?? "";
        if (msg.includes("phone") && (msg.includes("disabled") || msg.includes("not enabled") || msg.includes("provider"))) {
          toast.error("Phone sign-in isn't configured yet. Use email + password or 'Forgot password' to email yourself a magic link.");
          setShowPhoneLogin(false);
          return;
        }
        throw error;
      }

      setOtpSent(true);
      toast.success("Verification code sent!");
    } catch (error: any) {
      console.error("Phone OTP error:", error);
      toast.error(error.message || "Failed to send code");
    } finally {
      setPhoneLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!otpCode.trim()) {
      toast.error("Please enter the verification code");
      return;
    }
    const norm = normalizePhone(phoneNumber);
    if (!norm.ok) {
      toast.error(norm.reason || "Invalid phone number");
      return;
    }

    setPhoneLoading(true);
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        phone: norm.phone,
        token: otpCode,
        type: "sms",
      });

      if (error) throw error;

      if (!data.user || !data.session) throw new Error("We couldn't start your session. Please sign in again.");
      const destination = await destinationFor(data.user.id, "dashboard");
      toast.success("Welcome!");
      navigate(destination);
    } catch (error: any) {
      console.error("OTP verification error:", error);
      toast.error(error.message || "Invalid code");
    } finally {
      setPhoneLoading(false);
    }
  };

  // Passwordless sign-in. Agents forget passwords and then stop trying to get on
  // the platform at all, so a link in their inbox is the shortest path in. Uses the
  // branded Resend sender (send-password-reset type magic_link) rather than
  // Supabase's built-in auth email, which is rate-limited well below a full team
  // signing in on the same morning.
  const handleEmailSignInLink = async () => {
    const email = (watchedEmail || "").trim();
    if (!email || !email.includes("@")) {
      toast.error("Type your email in the box above first, then tap this.");
      return;
    }
    setLinkLoading(true);
    try {
      const { error } = await supabase.functions.invoke("send-password-reset", {
        body: { email, type: "magic_link" },
      });
      if (error) throw error;
      toast.success("If this email matches an account, check your inbox and spam folder for a sign-in link.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not send the sign-in link.";
      console.error("magic-link send failed:", err);
      toast.error(msg);
    } finally {
      setLinkLoading(false);
    }
  };

  const handleRecoveryOpenChange = (open: boolean) => {
    if (resetLoading) return;
    setRecoveryOpen(open);
    if (open) {
      setRecoveryEmail((watchedEmail || "").trim());
      setResetRequested(false);
      setRecoveryError("");
    }
  };

  const handleForgotPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (resetLoading) return;

    const email = recoveryEmail.trim();
    setRecoveryError("");
    if (!loginSchema.shape.email.safeParse(email).success) {
      setRecoveryError("Enter a valid email address.");
      return;
    }

    setResetLoading(true);
    try {
      await requestPasswordReset(email);
      setResetRequested(true);
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Could not request a reset. Please try again.");
    } finally {
      setResetLoading(false);
    }
  };

  return (
    <main className="galaxy-signin min-h-[100dvh] flex items-center justify-center px-4 py-8 relative overflow-x-hidden bg-background text-foreground">
      {/* PL-013: explicit dark surface — Welcome-back page rendered white in
          some hydration paths. bg-background + text-foreground bind to the
          dark theme tokens regardless of pre-paint state. */}
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className="galaxy-signin-grid w-full relative z-10"
      >
        <div className="galaxy-signin-intro">
          <Link to="/" className="inline-flex items-center gap-4 mb-6 group">
            <GalaxyLogo className="h-14 w-auto" />
          </Link>
          <h1 className="galaxy-signin-title">Sign in to Galaxy</h1>
          <p className="mt-3 text-base text-muted-foreground">Access your leads, training, and production dashboard.</p>
        </div>

        <GlassCard className="galaxy-signin-form p-4 sm:p-8">
          {showPhoneLogin ? (
            <div className="space-y-4">
              <h3 className="text-lg font-semibold text-center">Sign in with Phone</h3>
              
              {!otpSent ? (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="phone">Phone Number</Label>
                    <div className="relative">
                      <Phone className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="phone"
                        type="tel"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="+1 (555) 123-4567"
                        className="pl-10 bg-input"
                        autoFocus
                      />
                    </div>
                  </div>
                  <GradientButton
                    type="button"
                    className="w-full"
                    onClick={handleSendOtp}
                    disabled={phoneLoading}
                  >
                    {phoneLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    ) : null}
                    Send Verification Code
                  </GradientButton>
                </>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="otp">Verification Code</Label>
                    <Input
                      id="otp"
                      type="text"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className="bg-input text-center text-2xl tracking-widest"
                      maxLength={6}
                      autoFocus
                    />
                  </div>
                  <GradientButton
                    type="button"
                    className="w-full"
                    onClick={handleVerifyOtp}
                    disabled={phoneLoading}
                  >
                    {phoneLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    ) : null}
                    Verify & Sign In
                  </GradientButton>
                </>
              )}

              <Button
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setShowPhoneLogin(false);
                  setOtpSent(false);
                  setPhoneNumber("");
                  setOtpCode("");
                }}
              >
                Back to email login
              </Button>
            </div>
          ) : (
            <>
              <div className="mb-5 rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm text-muted-foreground">
                Use your account email and password, or request a sign-in link.
              </div>

              <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="email"
                      type="email"
                      autoComplete="email"
                      {...register("email")}
                      placeholder="you@example.com"
                      className="pl-10 bg-input"
                    />
                  </div>
                  {errors.email && (
                    <p className="text-sm text-destructive">{errors.email.message}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="password">Password</Label>
                    <Dialog open={recoveryOpen} onOpenChange={handleRecoveryOpenChange}>
                      <DialogTrigger asChild>
                        <Button type="button" variant="link" className="h-auto p-0">Forgot password?</Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>Reset your password</DialogTitle>
                          <DialogDescription>Enter the email you use to sign in to Galaxy.</DialogDescription>
                        </DialogHeader>
                        {resetRequested ? (
                          <div className="space-y-4">
                            <p role="status" className="break-words text-sm">
                              If an account matches <strong>{recoveryEmail.trim()}</strong>, you’ll receive a reset link.
                              Check your inbox and spam folder.
                            </p>
                            <Button className="w-full" type="button" onClick={() => handleRecoveryOpenChange(false)}>
                              Back to sign in
                            </Button>
                            <Button className="w-full" type="button" variant="ghost" onClick={() => setResetRequested(false)}>
                              Try a different email
                            </Button>
                          </div>
                        ) : (
                          <form className="space-y-4" onSubmit={handleForgotPassword} noValidate>
                            <div className="space-y-2">
                              <Label htmlFor="recovery-email">Sign-in email</Label>
                              <Input id="recovery-email" type="email" autoComplete="email" value={recoveryEmail}
                                disabled={resetLoading} aria-invalid={Boolean(recoveryError)}
                                aria-describedby={recoveryError ? "recovery-error" : undefined}
                                onChange={(event) => { setRecoveryEmail(event.target.value); setRecoveryError(""); }} />
                              {recoveryError && <p id="recovery-error" role="alert" className="text-sm text-destructive">{recoveryError}</p>}
                            </div>
                            <Button className="w-full" type="submit" disabled={resetLoading}>
                              {resetLoading ? "Requesting…" : "Email me a reset link"}
                            </Button>
                          </form>
                        )}
                        <p className="text-sm text-muted-foreground">
                          Forgot your email or lost access to it? Contact your Galaxy admin to recover your account.
                        </p>
                      </DialogContent>
                    </Dialog>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="password"
                      type="password"
                      autoComplete="current-password"
                      {...register("password")}
                      placeholder="••••••••"
                      className="pl-10 bg-input"
                    />
                  </div>
                  {errors.password && (
                    <p className="text-sm text-destructive">{errors.password.message}</p>
                  )}
                </div>

                <GradientButton type="submit" className="w-full" disabled={isLoading}>
                  {isLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      Signing in...
                    </>
                  ) : (
                    "Sign In"
                  )}
                </GradientButton>
              </form>

              <div className="mt-4">
                <div className="relative mb-3">
                  <div className="absolute inset-0 flex items-center" aria-hidden>
                    <span className="w-full border-t border-border" />
                  </div>
                  <div className="relative flex justify-center">
                    <span className="bg-card px-2 text-xs text-muted-foreground">or</span>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={handleEmailSignInLink}
                  disabled={linkLoading}
                >
                  {linkLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      Sending link…
                    </>
                  ) : (
                    <>
                      <Mail className="h-4 w-4 mr-2" />
                      Email me a sign-in link
                    </>
                  )}
                </Button>
                <p className="mt-2 text-center text-xs text-muted-foreground">
                  No password needed. The link signs you straight in.
                </p>
              </div>

            </>
          )}

          <div className="mt-6 p-4 rounded-lg bg-primary/5 border border-primary/20 text-center">
            <p className="text-sm font-medium mb-2">Agent daily-numbers account?</p>
            <p className="text-xs text-muted-foreground mb-3">
              Use this only if your agent portal account was created separately.
            </p>
            <Button
              variant="outline"
              className="w-full"
              onClick={() => navigate("/agent-login")}
            >
              Agent Login →
            </Button>
          </div>

          <p className="mt-4 text-center text-sm text-muted-foreground leading-snug">
            Contact your admin for account access.
          </p>
        </GlassCard>
      </motion.div>
    </main>
  );
}
