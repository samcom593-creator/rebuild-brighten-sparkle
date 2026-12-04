import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BUSINESS_TZ, formatDay } from "@/lib/calendarTime";
import { supabase } from "@/integrations/supabase/client";

const filters = {
  all: "All plans",
  not_returning: "Not coming back",
  coming_back: "Coming back",
  unconfirmed: "No confirmed plan",
} as const;
type Filter = keyof typeof filters;
type Decision = Exclude<Filter, "all"> | "undecided";

type ReturnEntry = { plan: Decision; note: string | null; recordedAt: string | null };

export function useHireReturnFilter(viewer: string | undefined, agentIds: string[]) {
  const [selected, setSelected] = useState<Filter>("all");
  const ids = Array.from(new Set(agentIds)).sort();
  const active = !!viewer && selected !== "all";
  const query = useQuery({
    queryKey: ["hire-return-plans", viewer, ids],
    enabled: active && ids.length > 0,
    staleTime: 60_000, refetchOnWindowFocus: false, retry: false,
    queryFn: async ({ signal }) => {
      const plans: Record<string, ReturnEntry> = {};
      for (let i = 0; i < ids.length; i += 60) {
        const batch = ids.slice(i, i + 60);
        const { data, error } = await supabase.rpc("team_dashboard_return_plans", { p_agent_ids: batch }).abortSignal(signal);
        if (error) throw error;
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Return plans could not load.");
        for (const [id, entry] of Object.entries(data)) {
          if (!batch.includes(id) || !entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid hire return record.");
          const { plan, note, recorded_at } = entry;
          if (plan !== "coming_back" && plan !== "not_returning" && plan !== "undecided" && plan !== "unconfirmed") {
            throw new Error("Return plans could not be verified.");
          }
          if (plan === "unconfirmed") plans[id] = { plan, note: null, recordedAt: null };
          else if (typeof note === "string" && typeof recorded_at === "string" && Number.isFinite(Date.parse(recorded_at))) {
            plans[id] = { plan, note, recordedAt: recorded_at };
          } else throw new Error("Return decision details could not be verified.");
        }
      }
      return plans;
    },
  });
  const waiting = active && ids.length > 0 && query.data === undefined;
  function includes(id: string) {
    if (!active) return true;
    const plan = query.data?.[id]?.plan;
    return plan === selected || (selected === "unconfirmed" && plan === "undecided");
  }
  return { selected, setSelected, active, waiting, includes, query };
}

export function ReturnDecisionNote({ entry }: { entry?: ReturnEntry }) {
  if (!entry?.recordedAt || entry.plan === "unconfirmed") return null;
  return <div className="min-w-0 text-sm">
    <p className="font-semibold">{entry.plan === "undecided" ? "Undecided" : filters[entry.plan]}</p>
    <p className="text-xs text-muted-foreground">Reported {formatDay(entry.recordedAt, BUSINESS_TZ)}</p>
    {entry.note && <p className="mt-1 whitespace-pre-wrap break-words">{entry.note}</p>}
  </div>;
}

export function HireReturnFilter({ filter, count }: { filter: ReturnType<typeof useHireReturnFilter>; count: number }) {
  const selectId = useId();
  return <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    <label htmlFor={selectId} className="font-medium">Return plan</label>
    <select id={selectId} className="min-h-11 rounded-lg border border-input bg-background px-3 text-foreground"
        value={filter.selected} onChange={(event) => filter.setSelected(event.target.value as Filter)}>
        {Object.entries(filters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    {filter.active && (filter.query.isError ? <span role="alert">Return plans unavailable. <button type="button" className="min-h-11 underline" onClick={() => void filter.query.refetch()}>Retry</button></span>
      : <span role="status" className="text-muted-foreground">{filter.waiting ? "Loading return plans…" : count + (count === 1 ? " hire" : " hires")}</span>)}
  </div>;
}
