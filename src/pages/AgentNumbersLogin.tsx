import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { BarChart3, Mail, Lock, Loader2, TrendingUp, Trophy, Target, ArrowLeft, CheckCircle, Phone, Check, SearchX } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import galaxyIcon from "@/assets/galaxy-icon.png";
import { usePageTitle } from "@/hooks/usePageTitle";
import { track } from "@/lib/analytics";
import { resolveBrand } from "@/config/brand";
import { homeForRoles } from "@/lib/homeForRoles";
import { readLoginReturn, type LoginReturnLocation } from "@/lib/loginReturn";

const BRAND = resolveBrand();

type FlowStep = "identifier" | "password" | "set-password" | "not-on-file" | "reset-sent";

const identifierSchema = z.object({
  identifier: z.string().min(1, "Email or phone is required"),
});

const passwordSchema = z.object({
  password: z.string().min(6, "Password must be at least 6 characters"),
});

// Simplified: only password required for CRM users
const setPasswordSchema = z.object({
  password: z.string().min(6, "Password must be at least 6 characters"),
});

type IdentifierFormData = z.infer<typeof identifierSchema>;
type PasswordFormData = z.infer<typeof passwordSchema>;
type SetPasswordFormData = z.infer<typeof setPasswordSchema>;

export default function AgentNumbersLogin() {
  usePageTitle("Agent Login · Galaxy Daily Numbers");
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { pathname: returnPath, href: returnHref } =
    readLoginReturn((location.state as { from?: LoginReturnLocation } | null)?.from) ?? {};
  const passwordRequest = useRef(false);
  
  const [step, setStep] = useState<FlowStep>("identifier");
  const [email, setEmail] = useState("");
  const [agentName, setAgentName] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCheckingIdentifier, setIsCheckingIdentifier] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  // Check URL params for setup flow
  useEffect(() => {
    const setupParam = searchParams.get("setup");
    const emailParam = searchParams.get("email");
    
    if (setupParam === "true" && emailParam) {
      setEmail(emailParam);
      setStep("set-password");
    }
  }, [searchParams]);

  const destinationFor = useCallback(async (userId: string) => {
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId);
    const home = homeForRoles((roles ?? []).map(role => role.role as string));
    if (returnHref && (returnPath === "/numbers" || returnPath === "/agent-portal"
      || (returnPath === "/apex-daily-numbers" && roles?.some(role => role.role === "admin")))) return returnHref;
    return `/${home}`;
  }, [returnPath, returnHref]);

  useEffect(() => {
    let cancelled = false;
    const checkSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || cancelled || passwordRequest.current) return;
      const destination = await destinationFor(session.user.id);
      if (!cancelled && !passwordRequest.current) navigate(destination, { replace: true });
    };
    void checkSession();
    return () => { cancelled = true; };
  }, [destinationFor, navigate]);

  const identifierForm = useForm<IdentifierFormData>({
    resolver: zodResolver(identifierSchema),
  });

  const passwordForm = useForm<PasswordFormData>({
    resolver: zodResolver(passwordSchema),
  });

  const setPasswordForm = useForm<SetPasswordFormData>({
    resolver: zodResolver(setPasswordSchema),
  });


  const handleIdentifierSubmit = async (data: IdentifierFormData) => {
    setIsCheckingIdentifier(true);
    const input = data.identifier.trim();

    try {
      const { data: result, error } = await supabase.functions.invoke("check-email-status", {
        body: { identifier: input },
      });

      if (error) throw error;

      const { inCRM, hasAuthAccount, agentName: name, agentEmail } = result;
      
      // Use the email from CRM (important for phone lookups)
      const emailToUse = agentEmail || input;
      setEmail(emailToUse.toLowerCase().trim());
      setAgentName(name);

      if (inCRM && hasAuthAccount) {
        // Existing user with auth - show password field
        setStep("password");
      } else if (inCRM && !hasAuthAccount) {
        // CRM user without auth - just need password (name already in CRM)
        setStep("set-password");
      } else {
        // Not on file. This step used to offer "Create your account", which
        // invoked create-new-agent-account. Since the 2026-10-06 invite
        // redesign that function refuses every caller who is not a signed-in
        // admin or manager, so the form could never succeed for the logged-out
        // visitor it was shown to: 15 of 15 attempts refused (401) on
        // 2026-10-09 from one person who retried for four minutes and left.
        // New agents get their login from the invite link (/hire/:token);
        // people who are not hired yet start at /apply.
        track("agent_login_not_on_file", { identifier_kind: input.includes("@") ? "email" : "phone" });
        setStep("not-on-file");
      }
    } catch (error: any) {
      console.error("Error checking identifier:", error);
      toast.error("Failed to check. Please try again.");
    } finally {
      setIsCheckingIdentifier(false);
    }
  };

  const redirectAfterLogin = async (userId?: string, usedPassword?: string) => {
    if (!userId) throw new Error("We couldn't start your session. Please sign in again.");
    if (usedPassword === "123456") {
      const { data: agent } = await supabase.from("agents")
        .select("portal_password_set").eq("user_id", userId).maybeSingle();
      if (agent && !agent.portal_password_set) {
        navigate("/dashboard/settings?force_password_change=true", { replace: true });
        return;
      }
    }
    navigate(await destinationFor(userId), { replace: true });
  };

  const handlePasswordSubmit = async (data: PasswordFormData) => {
    if (passwordRequest.current) return;
    passwordRequest.current = true;
    setIsLoading(true);
    
    try {
      const { data: authenticated, error } = await supabase.auth.signInWithPassword({
        email,
        password: data.password,
      });

      if (error) throw error;

      await redirectAfterLogin(authenticated.session?.user.id, data.password);
      toast.success("Welcome back!");
    } catch (error: any) {
      console.error("Login error:", error);
      if (error.message.includes("Invalid login")) {
        // MP-316: there is no default password. Accounts are created with a random one nobody is told
        // (supabase/functions/add-agent), so a first-time agent gets in by setting their own from the reset email.
        toast.error("Wrong password. First time signing in? Tap 'Forgot password?' and we will email you a link to set one.");
      } else {
        toast.error(error.message || "Failed to sign in");
      }
    } finally {
      passwordRequest.current = false;
      setIsLoading(false);
    }
  };

  const handleSetPasswordSubmit = async (data: SetPasswordFormData) => {
    if (passwordRequest.current) return;
    passwordRequest.current = true;
    setIsLoading(true);
    
    try {
      const { data: result, error } = await supabase.functions.invoke("setup-agent-password", {
        body: { email, password: data.password },
      });

      if (error) throw error;
      if (result.error) throw new Error(result.error);

      toast.success("Password set! Signing you in...");

      // Now sign in
      const { data: authenticated, error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password: data.password,
      });

      if (signInError) throw signInError;

      await redirectAfterLogin(authenticated.session?.user.id);
    } catch (error: any) {
      console.error("Setup error:", error);
      toast.error(error.message || "Failed to set password");
    } finally {
      passwordRequest.current = false;
      setIsLoading(false);
    }
  };


  const handleForgotPassword = async () => {
    if (!email) {
      toast.error("Please enter your email first");
      return;
    }

    setIsLoading(true);
    try {
      // Use our custom edge function to send branded reset email via Resend
      const { error } = await supabase.functions.invoke("send-password-reset", {
        body: { email, type: "reset" },
      });

      if (error) throw error;

      setStep("reset-sent");
      toast.success("Password reset email sent!");
    } catch (error: any) {
      console.error("Reset error:", error);
      toast.error("Failed to send reset email");
    } finally {
      setIsLoading(false);
    }
  };

  const handleBack = () => {
    setStep("identifier");
    setEmail("");
    setAgentName(null);
    identifierForm.reset();
    passwordForm.reset();
    setPasswordForm.reset();
  };

  const features = [
    { icon: BarChart3, text: "Track daily production" },
    { icon: TrendingUp, text: "See your ranking" },
    { icon: Trophy, text: "Compete on leaderboard" },
  ];

  const getStepTitle = () => {
    switch (step) {
      case "identifier": return "Sign in to log your production";
      case "password": return agentName ? `Welcome back, ${agentName.split(" ")[0]}!` : "Enter your password";
      case "set-password": return agentName ? `Welcome, ${agentName.split(" ")[0]}! 👋` : "Set your password";
      case "not-on-file": return "We couldn't find you";
      case "reset-sent": return "Check your email";
      default: return "";
    }
  };

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4 overflow-hidden">
      {/* Static background gradients — no infinite animations */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,hsl(var(--primary)/0.15)_0%,transparent_50%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_right,hsl(var(--chart-2)/0.1)_0%,transparent_50%)]" />
      
      {/* Static floating elements — no repeat animations */}
      <div className="absolute top-20 left-10 w-20 h-20 rounded-full bg-primary/10 blur-xl" />
      <div className="absolute bottom-20 right-10 w-32 h-32 rounded-full bg-primary/5 blur-xl" />
      
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md relative z-10"
      >
        {/* Header with branding */}
        <div className="text-center mb-8">
          <motion.div 
            className="inline-flex items-center justify-center mb-4"
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: "spring", delay: 0.2 }}
          >
            <div className="relative">
              <div className="absolute inset-0 bg-primary/20 rounded-md blur-xl" />
              <img 
                src={galaxyIcon} 
                alt="Galaxy" 
                className="h-16 w-16 rounded-md relative z-10 shadow-lg shadow-primary/20" 
              />
            </div>
          </motion.div>
          
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
          >
            <h1 className="text-3xl font-bold mb-2 text-foreground">
              Galaxy Daily Numbers
            </h1>
            <p className="text-muted-foreground">{getStepTitle()}</p>
          </motion.div>
        </div>

        {/* Feature highlights - only show on identifier step */}
        <AnimatePresence mode="popLayout">
          {step === "identifier" && (
            <motion.div 
              className="flex justify-center gap-4 mb-6"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ delay: 0.4 }}
            >
              {features.map((feature, i) => (
                <motion.div
                  key={feature.text}
                  className="flex flex-col items-center gap-1 text-xs text-muted-foreground"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.5 + i * 0.1 }}
                >
                  <div className="p-2 rounded-lg bg-primary/10 text-primary">
                    <feature.icon className="h-4 w-4" />
                  </div>
                  <span className="text-center">{feature.text}</span>
                </motion.div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="popLayout">
          {/* Step 1: Email/Phone Input */}
          {step === "identifier" && (
            <motion.div
              key="identifier-step"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
            >
              <GlassCard className="p-8">
                <form onSubmit={identifierForm.handleSubmit(handleIdentifierSubmit)} className="space-y-5">
                  <div className="space-y-2">
                    <Label htmlFor="identifier" className="text-sm font-medium">Email or Phone</Label>
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="identifier"
                        type="text"
                        {...identifierForm.register("identifier")}
                        placeholder="your@email.com or (555) 123-4567"
                        className="pl-10 bg-input h-11"
                        autoComplete="username"
                        autoFocus
                      />
                    </div>
                    {identifierForm.formState.errors.identifier && (
                      <p className="text-sm text-destructive">{identifierForm.formState.errors.identifier.message}</p>
                    )}
                  </div>

                  <GradientButton 
                    type="submit" 
                    className="w-full h-11 text-base font-semibold" 
                    disabled={isCheckingIdentifier}
                  >
                    {isCheckingIdentifier ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Checking...
                      </>
                    ) : (
                      <>
                        Continue
                        <ArrowLeft className="h-4 w-4 ml-2 rotate-180" />
                      </>
                    )}
                  </GradientButton>
                </form>
              </GlassCard>
            </motion.div>
          )}

          {/* Step 2a: Password (existing user) */}
          {step === "password" && (
            <motion.div
              key="password-step"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
            >
              <GlassCard className="p-8">
                <form onSubmit={passwordForm.handleSubmit(handlePasswordSubmit)} className="space-y-5">
                  <div className="p-3 rounded-lg bg-primary/10 text-sm text-center mb-2">
                    <Mail className="h-4 w-4 inline mr-2" />
                    {email}
                  </div>
                  <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-sm text-center text-amber-600 dark:text-amber-400">
                    First time signing in and never set a password?{" "}
                    <button type="button" onClick={handleForgotPassword} disabled={isLoading} className="font-semibold underline">
                      Email me a link to set one
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-sm font-medium">Password</Label>
                      <button
                        type="button"
                        onClick={handleForgotPassword}
                        className="text-xs text-primary hover:text-primary/80 transition-colors"
                        disabled={isLoading}
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="password"
                        type="password"
                        {...passwordForm.register("password")}
                        placeholder="••••••••"
                        className="pl-10 bg-input h-11"
                        autoComplete="current-password"
                        autoFocus
                      />
                    </div>
                    {passwordForm.formState.errors.password && (
                      <p className="text-sm text-destructive">{passwordForm.formState.errors.password.message}</p>
                    )}
                  </div>

                  <div className="flex items-center space-x-2">
                    <Checkbox 
                      id="remember-me" 
                      checked={rememberMe}
                      onCheckedChange={(checked) => setRememberMe(checked === true)}
                    />
                    <Label htmlFor="remember-me" className="text-sm text-muted-foreground cursor-pointer">
                      Remember me
                    </Label>
                  </div>

                  <GradientButton 
                    type="submit" 
                    className="w-full h-11 text-base font-semibold" 
                    disabled={isLoading}
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Signing in...
                      </>
                    ) : (
                      <>
                        <Target className="h-4 w-4 mr-2" />
                        Sign In & Log Numbers
                      </>
                    )}
                  </GradientButton>

                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleBack}
                    className="w-full"
                  >
                    <ArrowLeft className="h-4 w-4 mr-2" />
                    Use different email
                  </Button>
                </form>
              </GlassCard>
            </motion.div>
          )}

          {/* Step 2b: Set Password (CRM user, no auth) - SIMPLIFIED: just password */}
          {step === "set-password" && (
            <motion.div
              key="set-password-step"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
            >
              <GlassCard className="p-8">
                <form onSubmit={setPasswordForm.handleSubmit(handleSetPasswordSubmit)} className="space-y-5">
                  {/* Welcome banner with name */}
                  {agentName && (
                    <div className="p-4 rounded-lg bg-white dark:bg-card border border-primary/20 text-center">
                      <CheckCircle className="h-5 w-5 inline mr-2 text-primary" />
                      <span className="font-medium">We found you, {agentName}!</span>
                    </div>
                  )}

                  <div className="p-2 rounded-lg bg-muted/50 text-xs text-center text-muted-foreground">
                    <Mail className="h-3 w-3 inline mr-1" />
                    {email}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="set-password" className="text-sm font-medium">Create a Password</Label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        id="set-password"
                        type="password"
                        {...setPasswordForm.register("password")}
                        placeholder="Choose a password (6+ characters)"
                        className="pl-10 bg-input h-11"
                        autoComplete="new-password"
                        autoFocus
                      />
                    </div>
                    {setPasswordForm.formState.errors.password && (
                      <p className="text-sm text-destructive">{setPasswordForm.formState.errors.password.message}</p>
                    )}
                  </div>

                  <GradientButton 
                    type="submit" 
                    className="w-full h-11 text-base font-semibold" 
                    disabled={isLoading}
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Setting up...
                      </>
                    ) : (
                      <>
                        <Target className="h-4 w-4 mr-2" />
                        Set Password & Log In
                      </>
                    )}
                  </GradientButton>

                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleBack}
                    className="w-full"
                  >
                    <ArrowLeft className="h-4 w-4 mr-2" />
                    Use different email
                  </Button>
                </form>
              </GlassCard>
            </motion.div>
          )}

          {/* Step 2c: Not on file. Logins for new agents come from the invite link. */}
          {step === "not-on-file" && (
            <motion.div
              key="not-on-file-step"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
            >
              <GlassCard className="p-8 space-y-5">
                <div className="text-center">
                  <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary/10 text-primary mb-3">
                    <SearchX className="h-7 w-7" />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    No agent account is on file for
                  </p>
                  <p className="text-sm font-medium break-all">{email}</p>
                </div>

                <div className="p-4 rounded-lg bg-muted/50 text-sm space-y-1">
                  <p className="font-medium">Already hired?</p>
                  <p className="text-muted-foreground">
                    Your login comes from the invite link your manager sends you. Open that link to set
                    your password, or ask your manager to resend it. If you signed up with a different
                    email or phone, try that one.
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-muted/50 text-sm space-y-3">
                  <div className="space-y-1">
                    <p className="font-medium">Not with {BRAND.shortName} yet?</p>
                    <p className="text-muted-foreground">Apply first. Once you are hired, your manager sends your invite link.</p>
                  </div>
                  <GradientButton
                    type="button"
                    className="w-full h-11 text-base font-semibold"
                    onClick={() => navigate("/apply")}
                  >
                    Apply to Join {BRAND.shortName}
                  </GradientButton>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleBack}
                  className="w-full"
                >
                  <ArrowLeft className="h-4 w-4 mr-2" />
                  Try a different email or phone
                </Button>
              </GlassCard>
            </motion.div>
          )}

          {/* Reset Email Sent */}
          {step === "reset-sent" && (
            <motion.div
              key="reset-sent-step"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
            >
              <GlassCard className="p-8 text-center">
                <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-accent/10 text-accent-foreground mb-4">
                  <CheckCircle className="h-8 w-8" />
                </div>
                <h3 className="text-lg font-semibold mb-2">Check Your Email</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  We've sent a password reset link to <strong>{email}</strong>. Click the link to set a new password.
                </p>
                <Button
                  variant="outline"
                  onClick={handleBack}
                  className="w-full"
                >
                  <ArrowLeft className="h-4 w-4 mr-2" />
                  Back to Sign In
                </Button>
              </GlassCard>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Footer */}
        <motion.p 
          className="text-center text-xs text-muted-foreground mt-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.7 }}
        >
          Galaxy Financial • Daily Production Tracker
        </motion.p>
      </motion.div>
    </main>
  );
}
