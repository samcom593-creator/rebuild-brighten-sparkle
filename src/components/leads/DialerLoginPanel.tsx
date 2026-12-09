import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Owner: tap an agent's name in Lead Manager -> their dialer login, or "Create dialer login" (Sam 2026-12-09).
// The site records the request; the Mac makes the ReadyMode login within about a minute and parks it OFF.
// It only goes on when the owner flips the Dialer switch.

type RpcResult = PromiseLike<{ data: unknown; error: { message: string } | null }>;
const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcResult;

export type DialerLoginStatus = {
  agent: boolean;
  name: string | null;
  licensed: boolean;
  login: { uid: number; name: string; allowed: boolean; actual: string } | null;
  request: { status: "pending" | "working" | "done" | "failed"; detail: string | null; requested_at: string; done_at: string | null } | null;
};

export type DialerLoginView =
  | { kind: "has_login"; text: string }
  | { kind: "creating"; text: string }
  | { kind: "made"; text: string }
  | { kind: "failed"; text: string }
  | { kind: "not_licensed"; text: string }
  | { kind: "no_agent"; text: string }
  | { kind: "can_create"; text: string };

/** What to show under a name. A finished request only counts until the login itself shows up. */
export function dialerLoginView(s: DialerLoginStatus): DialerLoginView {
  if (s.login) return { kind: "has_login", text: `Dialer login “${s.login.name}” · ${s.login.allowed ? "On" : "Off"}` };
  if (!s.agent) return { kind: "no_agent", text: "No agent record for this login." };
  if (s.request?.status === "pending" || s.request?.status === "working") return { kind: "creating", text: "Making the dialer login. About a minute." };
  if (s.request?.status === "done") return { kind: "made", text: "Dialer login made. It is OFF until you switch it on." };
  if (!s.licensed) return { kind: "not_licensed", text: "Not licensed yet. No dialer login until they are." };
  if (s.request?.status === "failed") return { kind: "failed", text: `Last try failed: ${s.request.detail ?? "no reason given"}` };
  return { kind: "can_create", text: "No dialer login yet." };
}

export function DialerLoginPanel({ userId, compact = false, className }: { userId: string; compact?: boolean; className?: string }) {
  const cache = useQueryClient();
  const key = ["dialer-login-status", userId];
  const q = useQuery({
    queryKey: key,
    queryFn: async (): Promise<DialerLoginStatus> => {
      const { data, error } = await rpc("dialer_login_status", { p_user_id: userId });
      if (error) throw new Error(error.message);
      return data as DialerLoginStatus;
    },
    staleTime: 15_000,
    retry: false,
    refetchInterval: (query) => {
      const st = query.state.data?.request?.status;
      return st === "pending" || st === "working" ? 10_000 : false;
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await rpc("dialer_login_request", { p_user_id: userId });
      if (error) throw new Error(error.message);
      return data as { ok: boolean; reason?: string };
    },
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: key });
      void cache.invalidateQueries({ queryKey: ["access-switchboard"] });
    },
  });

  if (q.isError || !q.data) return null; // owner only: anyone else sees nothing
  const view = dialerLoginView(q.data);
  const canPress = view.kind === "can_create" || view.kind === "failed";
  const showText = !(compact && view.kind === "can_create");
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-sm", className)} data-testid="dialer-login-panel">
      {showText && (
        <span className={cn("inline-flex items-center gap-1.5", view.kind === "failed" ? "text-red-300" : view.kind === "made" ? "text-green-400" : "text-muted-foreground")}>
          {view.kind === "creating" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <KeyRound className="h-3.5 w-3.5" aria-hidden />}
          {view.text}
        </span>
      )}
      {canPress && (
        <Button type="button" size="sm" className="min-h-10" disabled={create.isPending} data-testid="create-dialer-login" onClick={() => create.mutate()}>
          {create.isPending ? "Sending…" : view.kind === "failed" ? "Try again" : "Create dialer login"}
        </Button>
      )}
      {(view.kind === "has_login" || view.kind === "made") && !compact && (
        <Button asChild size="sm" variant="outline" className="min-h-10"><Link to="/dashboard/lead-manager?view=access">Dialer switches</Link></Button>
      )}
      {create.isError && <span role="alert" className="text-red-300">Didn't send. Try again.</span>}
    </div>
  );
}
