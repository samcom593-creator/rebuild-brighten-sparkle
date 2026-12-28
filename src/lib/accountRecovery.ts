import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export const ACCOUNT_RECOVERY_PATH = "/login?recover=1";
export const ACCOUNT_SECURITY_PATH = "/dashboard/settings/security";

export async function requestPasswordReset(email: string, targetUserId?: string) {
  const { data, error } = await supabase.functions.invoke("send-password-reset", {
    body: { email, type: "reset", ...(targetUserId ? { targetUserId } : {}) },
  });
  const unavailable = error instanceof FunctionsFetchError || error instanceof FunctionsRelayError ||
    (error instanceof FunctionsHttpError && error.context.status >= 500);
  if (unavailable && !targetUserId) {
    const { error: fallbackError } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: new URL("/reset-password", window.location.origin).href,
    });
    if (fallbackError) throw new Error("Could not request a reset. Please try again.");
    return;
  }
  if (error instanceof FunctionsHttpError) {
    const { error: message } = await error.context.json().catch(() => ({}));
    if (typeof message === "string") throw new Error(message);
  }
  if (error) throw error;
  if (targetUserId ? !data?.accepted : data?.success !== true) {
    throw new Error("Could not submit the password reset request.");
  }
}
