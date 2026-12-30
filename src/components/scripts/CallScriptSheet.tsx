// The script, on the call screen (Sam, 2026-12-18: make the dialer impossible to fail). One tap opens the call
// script beside the lead with the client's name already in it, and every pushback answer one more tap away, so an
// agent never leaves the lead to go find the words. Same unlock rule as the Scripts page.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useScriptsUnlocked } from "@/hooks/useScriptsUnlocked";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ScriptBody } from "@/components/scripts/ScriptBody";
import { cn } from "@/lib/utils";

interface ScriptRow { id: string; title: string; category: string; body: string }

export const CALL_SCRIPTS_QUERY_KEY = ["call-scripts"] as const;

export function CallScriptSheet({ clientFirstName, veteran = false, size = "sm", className }: {
  clientFirstName?: string | null;
  veteran?: boolean;
  size?: "sm" | "lg";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="outline" size={size} className={cn(size === "lg" && "h-11", className)} data-testid="open-call-script">
          <ScrollText className="mr-1 h-3.5 w-3.5" aria-hidden /> Script
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-border/60 px-4 py-3 text-left">
          <SheetTitle>Call script</SheetTitle>
          <SheetDescription>{clientFirstName ? `Filled in for ${clientFirstName}.` : "Read it word for word."} Pushback answers are on the second tab.</SheetDescription>
        </SheetHeader>
        {open && <ScriptPanel clientFirstName={clientFirstName ?? null} veteran={veteran} />}
      </SheetContent>
    </Sheet>
  );
}

function ScriptPanel({ clientFirstName, veteran }: { clientFirstName: string | null; veteran: boolean }) {
  const access = useScriptsUnlocked();
  const { profile } = useAuth();
  const allowed = access.state === "staff" || access.state === "unlocked";
  const q = useQuery({
    queryKey: CALL_SCRIPTS_QUERY_KEY,
    enabled: allowed,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("sales_scripts" as never)
        .select("id, title, category, body").eq("is_active", true).in("category", ["inbound", "objections"])
        .order("sort_order", { ascending: true }).order("title");
      if (error) throw error;
      return (data ?? []) as unknown as ScriptRow[];
    },
  });
  const calls = useMemo(() => (q.data ?? []).filter((s) => s.category === "inbound"), [q.data]);
  const pushback = useMemo(() => (q.data ?? []).filter((s) => s.category === "objections"), [q.data]);
  const fallback = (veteran ? calls.find((s) => /\bvet/i.test(s.title)) : undefined) ?? calls[0];
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<"call" | "pushback">("call");
  const current = calls.find((s) => s.id === picked) ?? fallback;
  const agentName = profile?.full_name?.trim() || null;

  if (access.state === "loading") return <div className="space-y-2 p-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-40 w-full" /></div>;
  if (!allowed) {
    return (
      <div className="p-4 text-sm">
        <p className="font-semibold">Your scripts open when your required training is done.</p>
        <p className="mt-1 text-muted-foreground">
          {access.state === "unknown" ? "We could not read your training progress. Try again in a minute." : `${access.passed ?? 0} of ${access.total ?? 0} required modules passed.`}
        </p>
        <Link to="/dashboard/training/sales-course" className="mt-3 inline-block font-semibold text-primary hover:underline">Finish required modules</Link>
      </div>
    );
  }
  if (q.isLoading) return <div className="space-y-2 p-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-40 w-full" /></div>;
  if (q.isError) {
    return (
      <div className="p-4 text-sm">
        <p className="text-destructive">The scripts did not load.</p>
        <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void q.refetch()}>Try again</Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2" role="tablist" aria-label="Script type">
        <Button type="button" role="tab" aria-selected={tab === "call"} size="sm" variant={tab === "call" ? "default" : "outline"} onClick={() => setTab("call")}>Call script</Button>
        <Button type="button" role="tab" aria-selected={tab === "pushback"} size="sm" variant={tab === "pushback" ? "default" : "outline"} onClick={() => setTab("pushback")}>Pushback ({pushback.length})</Button>
        {tab === "call" && calls.length > 1 && (
          <select
            aria-label="Which call script"
            className="ml-auto h-9 max-w-[14rem] rounded-md border border-input bg-background px-2 text-sm"
            value={current?.id ?? ""}
            onChange={(e) => setPicked(e.target.value)}
          >
            {calls.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-2">
        {tab === "call" ? (
          current ? <ScriptBody key={current.id} body={current.body} clientName={clientFirstName} agentName={agentName} />
            : <p className="text-sm text-muted-foreground">No call script is published yet.</p>
        ) : pushback.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pushback answers are published yet.</p>
        ) : (
          <div className="space-y-2">
            {pushback.map((s) => (
              <details key={s.id} className="group rounded-lg border border-border/60">
                <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-semibold">
                  {s.title.replace(/^Objection\s*[—–-]\s*/i, "")}
                </summary>
                <div className="border-t border-border/60 px-3 py-2">
                  <ScriptBody body={s.body} clientName={clientFirstName} agentName={agentName} compact />
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
