import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Eye, EyeOff, KeyRound } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { GlassCard } from "@/components/ui/glass-card";

type Login =
  | { status: "none" }
  | { status: "off"; login: string }
  | { status: "on"; login: string; password: string; url: string; changed_at: string | null };

/** The agent's own ReadyMode login. The password only comes back while their dialer switch is on. */
export function MyDialerLogin() {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["my-readymode-login"],
    staleTime: 60_000,
    queryFn: async (): Promise<Login> => {
      const { data, error } = await supabase.rpc("my_readymode_login");
      if (error) throw error;
      const d = data as Record<string, unknown> | null;
      if (!d || typeof d.status !== "string") throw new Error("The dialer login response was incomplete.");
      return d as unknown as Login;
    },
  });
  if (!q.data || q.data.status === "none") return null;
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setCopied(`${label}-blocked`); // clipboard blocked: the value stays on screen to type by hand
    }
    setTimeout(() => setCopied(null), 1500);
  };
  return (
    <GlassCard className="flex flex-col gap-2 p-4" data-testid="my-dialer-login">
      <h2 className="flex items-center gap-2 text-sm font-bold"><KeyRound className="h-4 w-4" aria-hidden /> Your ReadyMode login</h2>
      {q.data.status === "off" ? (
        <p className="text-sm text-muted-foreground">
          Your dialer is switched off. Ask your manager to switch it on, then your password shows here.
        </p>
      ) : (
        <div className="flex flex-col gap-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Login ID</span>
            <strong className="font-mono">{q.data.login}</strong>
            <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => void copy("login", q.data.status === "on" ? q.data.login : "")}>
              <Copy className="h-3 w-3" aria-hidden />{copied === "login" ? "Copied" : copied === "login-blocked" ? "Copy blocked" : "Copy"}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Password</span>
            <strong className="font-mono">{show ? q.data.password : "••••••••••"}</strong>
            <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => setShow((s) => !s)}>
              {show ? <EyeOff className="h-3 w-3" aria-hidden /> : <Eye className="h-3 w-3" aria-hidden />}{show ? "Hide" : "Show"}
            </button>
            <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => void copy("password", q.data.status === "on" ? q.data.password : "")}>
              <Copy className="h-3 w-3" aria-hidden />{copied === "password" ? "Copied" : copied === "password-blocked" ? "Copy blocked" : "Copy"}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            This login is yours only. Every call is recorded and matched to the voice on it: if anyone else signs in with it,
            the password changes and your manager is told.{" "}
            <a className="underline" href={q.data.url} target="_blank" rel="noopener noreferrer">Open ReadyMode</a>
          </p>
        </div>
      )}
    </GlassCard>
  );
}
