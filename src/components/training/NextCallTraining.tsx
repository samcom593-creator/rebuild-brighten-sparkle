import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { drills, drillPath } from "@/lib/recordingPractice";
import { Button } from "@/components/ui/button";

interface Focus { mine: boolean; topic: string | null; examples: number; practice: string | null; dials: number; sales: number }
export function NextCallTraining() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["dialer-conversion", user?.id], enabled: !!user, staleTime: 60_000, gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Focus[]>("galaxy_conversion_dashboard");
      if (error) throw error;
      return data ?? [];
    },
  });
  const row = query.data?.find(person => person.mine);
  if (!row?.dials) return null;
  const drill = drills.find(item => item.id === row.topic);
  const ready = row.practice === "complete";
  return <section className="rounded-xl border border-primary/35 bg-card p-4">
    <p className="text-xs text-muted-foreground">Your last 7 days · {row.sales} marked sold / {row.dials} dials</p>
    <h2 className="mt-1 font-semibold">{drill ? drill.label + (ready ? " · apply your drill" : " · next practice") : "Review your last conversation"}</h2>
    <p className="my-2 text-sm">{drill ? drill.action : "Pick one moment to improve before the next call."}</p>
    <div className="flex flex-wrap gap-2"><Button size="sm" asChild><Link to={ready ? "/dashboard/dialer" : drill ? drillPath(drill.id) : "/dashboard/recordings"}>{ready ? "Return to dialing" : drill ? "Practice this objection" : "Open my recordings"}</Link></Button>
      <Button size="sm" variant="outline" asChild><Link to="/dashboard/dialer-conversion">See my numbers</Link></Button></div>
  </section>;
}
