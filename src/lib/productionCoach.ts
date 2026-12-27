import type { LeadsWaiting } from "@/lib/myLeads";
import type { AgentMomentum } from "@/hooks/useAgentMomentum";

export function nextPlay(w: LeadsWaiting, reviewsLeft: number | null) {
  const leads = "/dashboard/my-leads";
  if (w.callbacks > 0) return { title: "Keep your promise", why: `${w.callbacks} follow-up${w.callbacks === 1 ? " is" : "s are"} due. Work the oldest first.`, label: "Work due callbacks", to: leads };
  if (w.toCall > 0) {
    if (w.followupsWithoutTime > 0) return { title: "Lock in the next call", why: "Agree on a time with the client and save the callback.", label: "Work follow-ups", to: leads };
    if (w.neverCalled > 0) return { title: "Get the first result", why: `${w.neverCalled} awaiting a first outcome. Log the result before moving on.`, label: "Work my leads", to: leads };
    return { title: "Work the next lead", why: "Confirm the need, agree on the next step and save the result.", label: "Work my leads", to: leads };
  }
  const reason = w.closedHours ? "No open calling window confirmed." : w.scheduled ? "Your next calls are scheduled for later." :
    w.held ? "The remaining leads are on hold." : "No open leads in your list.";
  if (reviewsLeft !== null && reviewsLeft > 0) return { title: "Sharpen the close", why: `${reason} Review a call and save one change to practice.`, label: "Review my calls", to: "/dashboard/training/library?tab=calls" };
  return { title: "Protect your pipeline", why: `${reason} Check pending deals for missing steps.`, label: "Open pipeline", to: "/dashboard/agent-pipeline" };
}

export function dailyGap(d?: AgentMomentum) {
  if (!d?.has_agent || !Number.isFinite(d.ap_today) || !Number.isFinite(d.ap_target) || d.ap_target <= 0 ||
      !Number.isInteger(d.deals_today) || d.deals_today < 0 || !Number.isInteger(d.personal_deal_goal) || d.personal_deal_goal < 1 ||
      !Number.isInteger(d.goal) || d.goal < 1) return null;
  const deals = Math.max(d.personal_deal_goal, d.goal);
  return {
    premium: Math.max(0, Math.round(d.ap_target * 100) - Math.round(d.ap_today * 100)) / 100,
    dealsLeft: Math.max(0, deals - d.deals_today),
    deals,
    pct: Math.min(100, Math.max(0, 100 * d.ap_today / d.ap_target)),
    reviewsLeft: Number.isInteger(d.reviews_today) && Number.isInteger(d.review_goal) ? Math.max(0, d.review_goal - d.reviews_today) : null,
  };
}

// Only compare completed Phoenix days. An in-progress day can never replace a full day.
export function weekChange(days: readonly number[]) {
  if (days.length < 15 || !days.slice(-15, -1).every(Number.isFinite)) return null;
  const sum = (a: number, b: number) => days.slice(a, b).reduce((n, v) => n + Math.round(v * 100), 0);
  const current = sum(-8, -1);
  const before = sum(-15, -8);
  return { delta: (current - before) / 100, percent: before > 0 ? (current - before) * 100 / before : null };
}

export function incomePace(projected: number | null, target: number) {
  if (projected === null || !Number.isFinite(projected) || !Number.isFinite(target) || target <= 0) return null;
  const gap = (Math.round(target * 100) - Math.round(projected * 100)) / 100;
  return { gap, pct: Math.max(0, Math.min(100, projected / target * 100)) };
}

type Ledger = { gross: number; chargebacks: number };
export function netMovement(now: Ledger, prior: Ledger) {
  const cents = (n: number) => Math.round(n * 100);
  const earnings = cents(now.gross) - cents(prior.gross);
  const retention = cents(prior.chargebacks) - cents(now.chargebacks);
  return { earnings: earnings / 100, retention: retention / 100, net: (earnings + retention) / 100 };
}
