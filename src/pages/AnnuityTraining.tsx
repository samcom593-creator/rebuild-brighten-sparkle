// AnnuityTraining: curated annuity training for every agent. Product types, when to
// recommend, placing business that stays, suitability, objections.
//
// Agent copy carries no comp, commission or chargeback rates (Sam, 2026-12-18). Leaders
// (admin / manager, not while previewing as an agent) see one number-free comp note.

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  TrendingUp, CheckCircle2, AlertCircle, DollarSign, Calculator, ShieldCheck, Clock,
} from "lucide-react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { supabase } from "@/integrations/supabase/client";
import type { WorkflowRpc } from "@/integrations/supabase/workflow-rpcs";
import { PageHeader } from "@/components/ui/page-header";
import { TrainingWorkspaceNav } from "@/components/training/TrainingWorkspaceNav";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const MODULES = [
  {
    key: "intro", title: "Module 1 · What is an Annuity?", icon: TrendingUp,
    body: `An annuity is a contract between a client and a carrier that converts a lump sum (or a series of payments) into a guaranteed income stream, usually for retirement.

The 3 phases:
1. ACCUMULATION: client deposits money; it grows tax-deferred
2. ANNUITIZATION: they elect to start receiving income
3. PAYOUT: guaranteed income for life or for a term

Annuities are NOT life insurance. They protect against OUTLIVING money (longevity risk).`,
  },
  {
    key: "types", title: "Module 2 · The Annuity Types", icon: Calculator,
    body: `FIXED ANNUITY (FA)
• Guaranteed interest rate (like a CD but tax-deferred)
• Best for: conservative clients, retirees protecting principal
• Carrier examples: Athene, Fidelity & Guaranty

INDEXED ANNUITY (FIA)
• Interest tied to an index (S&P 500 etc.) with a cap and a floor
• Floor = no loss; cap = max upside
• Best for: clients who want upside without market risk
• Carrier examples: Athene, F&G, National Life

VARIABLE ANNUITY (VA)
• Money in subaccounts (essentially mutual funds inside a wrapper)
• Full market risk
• Requires series-6 or series-7 license; most Galaxy agents do NOT sell these
• Best for: high-net-worth investors with risk tolerance

IMMEDIATE ANNUITY (SPIA)
• Pay lump sum → get income starting next month
• Best for: clients who need income RIGHT NOW`,
  },
  {
    key: "when", title: "Module 3 · When to Recommend", icon: CheckCircle2,
    body: `RECOMMEND an annuity when the client has:
✓ A lump sum ($25K+) sitting in a checking or savings account earning nothing
✓ A maturing CD they need to roll
✓ An old 401(k) they want to move to safe money
✓ Anxiety about market crashes wiping their savings
✓ A need for guaranteed lifetime income
✓ A desire to leave money to a spouse with tax efficiency

DO NOT recommend an annuity when:
✗ The client has no emergency fund (annuities are NOT liquid)
✗ They will need the money in less than 5 years
✗ They're chasing high returns and not understanding the trade-off
✗ The surrender charge schedule would penalize their actual timeline

EVERY annuity sale requires SUITABILITY paperwork. No suitability = no sale.`,
  },
  {
    // Key stays "commission" so saved progress on this module carries over; the copy is about placing business that stays.
    key: "commission", title: "Module 4 · Business That Stays", icon: DollarSign,
    body: `Annuity business is paid on the money the client deposits, not on an annual premium like life insurance. That makes the first conversation the one that counts.

Set every case up to stay on the books:
• Walk the client through the surrender schedule before they sign, in plain words
• Show them the free-withdrawal amount they can take each year
• Confirm the money is not their emergency fund
• Match the term to when they will actually need the money

A client who understands the contract keeps it, refers friends, and calls you when the next CD matures.

Questions about how a specific product pays? Your manager has the carrier's current annuity schedule.`,
  },
  {
    key: "suitability", title: "Module 5 · Suitability + Compliance", icon: ShieldCheck,
    body: `EVERY annuity sale REQUIRES the following:

1) STATE-REQUIRED ANNUITY SUITABILITY CE
   Most states require a one-time 4-hour annuity training course before you can write your FIRST annuity in that state, plus a 1-hour update.

2) SUITABILITY FORM
   Filled out for EVERY annuity sale. Documents the client's age, financial picture, time horizon, liquidity needs, source of funds, and tax bracket. The carrier WILL reject the app if suitability is incomplete.

3) REPLACEMENT FORM (if applicable)
   If the client is moving money from another annuity, life insurance policy, or IRA, you must complete the state's replacement disclosure. Failure here is a license violation.

4) BEST INTEREST DOCUMENTATION (Reg BI states)
   You must document WHY the annuity you recommended is in the client's best interest vs. all alternatives.

DO NOT skip these. Annuity audits are common, and complete paperwork is what keeps your license, your client, and your business safe.`,
  },
  {
    key: "objections", title: "Module 6 · Top Objections", icon: AlertCircle,
    body: `"I'll lose access to my money."
→ "Most contracts let you take a set amount out each year with no charge, often 10%. I'll show you this one's exact number. If you stay liquid in your other accounts, the annuity becomes your guaranteed-growth bucket. Most retirees love having that lock-box."

"The fees are too high."
→ "Fixed and Indexed annuities have ZERO upfront fees. The carrier makes money on the spread. Optional income riders carry a fee, and I'll show it to you before we add one. Variable annuities DO have fees, but I'm not recommending one."

"What if the carrier goes under?"
→ "Fair question. Every carrier is rated for financial strength by agencies like AM Best. Let's pull up this carrier's rating together before you decide."

"I can do better in the market."
→ "You might. You might also take a year like 2008 and spend years getting back to even. An indexed annuity credits interest when the index rises, up to a cap, and in a down year you get zero, never a loss. That's the trade-off you choose."

"My financial advisor said don't buy one."
→ "Your advisor gets paid on assets under management. The day you move money to an annuity, they stop earning fees. Of course they say don't buy one. Get a second opinion from someone who isn't paid to keep your money in their book."`,
  },
];

const ANNUITY_PRODUCTS = ["Fixed (FA)", "Indexed (FIA)", "Variable (VA)", "Immediate (SPIA)"];

const TOTAL_WORDS = MODULES.reduce((sum, m) => sum + m.body.split(/\s+/).length, 0);
const READ_TIME_MIN = Math.max(1, Math.round(TOTAL_WORDS / 220));
const MODULE_KEYS = new Set(MODULES.map((m) => m.key));

/** Course id for these modules in hub_course_progress (Training Hub courses use "r-..." ids, so no collision). */
const ANNUITY_COURSE_ID = "annuities";
/** Device-only fallback, read and written ONLY when nobody is signed in. */
const SIGNED_OUT_STORAGE_KEY = "apex-annuity-training-completed";

function readSignedOutProgress(): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(SIGNED_OUT_STORAGE_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string" && MODULE_KEYS.has(key)) : []);
  } catch {
    return new Set();
  }
}

export default function AnnuityTraining() {
  usePageTitle("Annuity Training · Galaxy");
  const { user, isAdmin, isManager } = useAuth();
  const userId = user?.id ?? null;
  const { isPreviewing, previewRole } = useRolePreview();
  const leaderView = isPreviewing ? previewRole === "admin" || previewRole === "manager" : isAdmin || isManager;
  const [active, setActive] = useState(MODULES[0].key);
  const queryClient = useQueryClient();
  const progressKey = useMemo(() => ["annuity-training-progress", userId] as const, [userId]);

  // Signed in: Mark-as-Read lives on the account (hub_course_progress), so it follows the agent
  // to every device and a leader can read it. Signed out: this device only.
  const progress = useQuery({
    queryKey: progressKey,
    enabled: !!userId,
    staleTime: 60_000,
    queryFn: async (): Promise<string[]> => {
      // Scoped to this user explicitly: the admin select policy is OR'ed with select-own on this table.
      const { data, error } = await supabase
        .from("hub_course_progress")
        .select("item_id, kind")
        .eq("user_id", userId!)
        .eq("course_id", ANNUITY_COURSE_ID)
        .limit(50);
      if (error) throw error;
      return (data ?? []).filter((row) => row.kind === "lesson").map((row) => row.item_id);
    },
  });
  const [signedOutDone, setSignedOutDone] = useState<Set<string>>(readSignedOutProgress);

  const markRead = useMutation({
    mutationFn: async (key: string) => {
      const rpc = supabase.rpc.bind(supabase) as unknown as WorkflowRpc;
      const { data: saved, error } = await rpc("save_hub_course_progress", {
        p_course_id: ANNUITY_COURSE_ID,
        p_item_id: key,
        p_kind: "lesson",
      });
      if (error) throw error;
      if (saved?.item_id !== key || saved.kind !== "lesson") throw new Error("Missing progress confirmation");
      return key;
    },
    onSuccess: (key) => {
      // Only extend a list we actually read; otherwise re-read so the count is never short of the truth.
      if (queryClient.getQueryState(progressKey)?.status === "success") {
        queryClient.setQueryData<string[]>(progressKey, (prev) => (prev?.includes(key) ? prev : [...(prev ?? []), key]));
      } else {
        void queryClient.invalidateQueries({ queryKey: progressKey, exact: true });
      }
      void queryClient.invalidateQueries({ queryKey: ["hub-course-progress"] });
    },
    onError: () => {
      toast.error("Progress didn't save", { description: "Check your connection and tap Mark as Read again." });
    },
  });

  const completed = useMemo(
    () => (userId ? new Set((progress.data ?? []).filter((key) => MODULE_KEYS.has(key))) : signedOutDone),
    [userId, progress.data, signedOutDone],
  );
  const progressKnown = !userId || progress.isSuccess;

  const markDone = (key: string) => {
    if (completed.has(key)) return;
    if (!userId) {
      const next = new Set(signedOutDone).add(key);
      setSignedOutDone(next);
      window.localStorage.setItem(SIGNED_OUT_STORAGE_KEY, JSON.stringify([...next]));
      return;
    }
    markRead.mutate(key);
  };

  const sec = MODULES.find((m) => m.key === active)!;
  const Icon = sec.icon;
  const allDone = progressKnown && MODULES.every((m) => completed.has(m.key));
  const idx = MODULES.findIndex((m) => m.key === active);
  const savingThis = markRead.isPending && markRead.variables === sec.key;

  return (
    <div className="page-enter mx-auto w-full max-w-7xl space-y-5 px-4 pb-24 sm:px-6">
      <TrainingWorkspaceNav />
      <PageHeader
        eyebrow="Training"
        eyebrowIcon={<TrendingUp className="h-3 w-3" />}
        title="Annuity Training"
        subtitle="Annuity products, when to recommend, business that stays, suitability, objections. 6 modules. Read once, refresh quarterly."
        actions={
          <div className="flex items-center gap-2">
            {progressKnown && completed.size > 0 && !allDone && (
              <Badge variant="outline" className="text-11">
                {completed.size} of {MODULES.length} read
              </Badge>
            )}
            {allDone && (
              <Badge className="bg-emerald-500/20 text-emerald-700 border-emerald-500/30">
                <ShieldCheck className="h-3 w-3 mr-1" /> Training Complete
              </Badge>
            )}
          </div>
        }
      />

      <div className="overflow-hidden rounded-md border border-border bg-card">
        <div className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-primary" />
              <p className="text-[12px] font-bold uppercase tracking-[0.22em] text-primary">ANNUITY TRAINING</p>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-widest text-muted-foreground">
              <Clock className="h-3 w-3" />
              <span>~{READ_TIME_MIN} min read</span>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-widest text-muted-foreground">TOTAL MODULES</p>
              <p className="text-[28px] font-black leading-none tabular-nums">{MODULES.length}</p>
              <p className="text-[11px] tabular-nums text-muted-foreground">curated curriculum</p>
            </div>
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-widest text-muted-foreground">YOUR PROGRESS</p>
              {!progressKnown ? (
                <>
                  <p className="text-[28px] font-black leading-none text-muted-foreground">...</p>
                  {progress.isError ? (
                    <button type="button" className="text-[11px] text-primary underline-offset-2 hover:underline" onClick={() => void progress.refetch()}>
                      Load your progress
                    </button>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">loading your progress</p>
                  )}
                </>
              ) : allDone ? (
                <>
                  <p className="text-[28px] font-black leading-none">Done</p>
                  <p className="text-[11px] text-muted-foreground">training complete</p>
                </>
              ) : completed.size > 0 ? (
                <>
                  <p className="text-[28px] font-black leading-none tabular-nums">{completed.size}<span className="text-muted-foreground">/{MODULES.length}</span></p>
                  <p className="text-[11px] text-muted-foreground">read so far, keep going</p>
                </>
              ) : (
                <>
                  <p className="text-[28px] font-black leading-none">Start</p>
                  <p className="text-[11px] text-muted-foreground">Module 1 is up first</p>
                </>
              )}
            </div>
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-widest text-muted-foreground">READ TIME</p>
              <p className="text-[28px] font-black leading-none tabular-nums">{READ_TIME_MIN}<span className="ml-1 text-[14px] text-muted-foreground">min</span></p>
              <p className="text-[11px] tabular-nums text-muted-foreground">end to end</p>
            </div>
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-widest text-muted-foreground">PRODUCTS COVERED</p>
              <p className="text-[28px] font-black leading-none tabular-nums">{ANNUITY_PRODUCTS.length}</p>
              <p className="text-[11px] tabular-nums text-muted-foreground">FA · FIA · VA · SPIA</p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-4">
        {/* Module list */}
        <div className="space-y-1 lg:col-span-1">
          {MODULES.map((m, i) => (
            <button
              key={m.key}
              onClick={() => setActive(m.key)}
              className={`w-full text-left p-3 rounded-lg border transition-base flex items-center gap-2 ${
                active === m.key ? "border-amber-500 bg-amber-500/10" : "border-border hover:bg-muted/30"
              }`}
            >
              <span className={`h-6 w-6 rounded-full flex items-center justify-center text-11 font-bold shrink-0 ${
                completed.has(m.key) ? "bg-emerald-500 text-white" : "bg-muted text-muted-foreground"
              }`}>{completed.has(m.key) ? <CheckCircle2 className="h-3.5 w-3.5" /> : i + 1}</span>
              <span className="text-12 font-medium truncate">{m.title}</span>
            </button>
          ))}
        </div>

        {/* Module body */}
        <div className="lg:col-span-3">
          <Card>
            <CardContent className="p-5">
              <div className="flex items-center gap-2 mb-3">
                <Icon className="h-5 w-5 text-amber-500" />
                <h2 className="text-16 font-bold">{sec.title}</h2>
              </div>
              <div className="text-13 text-foreground/85 leading-relaxed whitespace-pre-line mb-5">
                {sec.body}
              </div>

              {leaderView && sec.key === "commission" && (
                <div className="mb-5 rounded-md border border-border bg-muted/30 p-3 text-12 text-muted-foreground">
                  <p className="mb-1 font-semibold text-foreground">Leader note: comp</p>
                  <p>
                    Agents see no comp rates on this page. Annuity business pays on the deposit, by the carrier's schedule,
                    and the carrier can charge it back if the contract is surrendered early. Use the carrier's current
                    annuity schedule when an agent asks how a product pays.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-border">
                <Button
                  variant="outline" size="sm" disabled={idx === 0}
                  onClick={() => setActive(MODULES[Math.max(0, idx - 1)].key)}
                >
                  ← Previous
                </Button>
                {progressKnown && completed.has(sec.key) ? (
                  <span className="inline-flex items-center text-12 font-semibold text-emerald-600" role="status">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Read
                  </span>
                ) : (
                  <Button size="sm" disabled={savingThis} onClick={() => markDone(sec.key)}>
                    {savingThis ? "Saving..." : "Mark as Read"}
                  </Button>
                )}
                <Button
                  size="sm" disabled={idx === MODULES.length - 1}
                  onClick={() => setActive(MODULES[Math.min(MODULES.length - 1, idx + 1)].key)}
                >
                  Next →
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
