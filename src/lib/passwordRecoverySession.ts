import type { AuthChangeEvent, Session } from "@supabase/supabase-js";

let recoveryUserId: string | null = null;
const listeners = new Set<() => void>();

export const getPasswordRecoveryUser = () => recoveryUserId;

export function subscribePasswordRecovery(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function clearPasswordRecovery() {
  if (recoveryUserId === null) return;
  recoveryUserId = null;
  listeners.forEach(listener => listener());
}

export function trackPasswordRecovery(openedRecoveryLink: boolean, event: AuthChangeEvent, session: Session | null) {
  if (event === "PASSWORD_RECOVERY" && openedRecoveryLink && session?.user.id) {
    recoveryUserId = session.user.id;
    listeners.forEach(listener => listener());
  } else if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && session?.user.id !== recoveryUserId)) {
    clearPasswordRecovery();
  }
}
