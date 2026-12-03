import { formatTeamScore } from "@/lib/teamScore";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Loader2, Users, GitBranch, Search } from "lucide-react";

// Sam-feedback 2026-06-01: track who recruited who. When Sam hires under a manager,
// surface that hierarchy + the manager's downline production. Reads through the
// admin-gated RPC get_team_downline_production() (SECURITY DEFINER + apex_is_admin()
// gate). A direct .from("v_agent_with_downline_production") 403s every caller — the
// view is security_invoker over agents + v_team_hierarchy, which authenticated can't
// read — and flipping it to a definer view would leak every manager's downline
// production to every agent (no uid filter). The RPC is the only safe read path
// (MP-WIB-TEAM-HIERARCHY-RPC).

type Row = {
  agent_id: string;
  name: string;
  email: string | null;
  invited_by_manager_id: string | null;
  manager_id: string | null;
  status: string;
  license_status: string | null;
  hired: string | null;
  own_ap_mtd: number;
  own_deals_mtd: number;
  direct_recruits: number;
  downline_size: number;
  downline_ap_mtd: number;
  team_ap_mtd: number;
};

const fmtMoney = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function TeamHierarchyWidget() {
  const [search, setSearch] = useState("");

  const { data, isLoading, isError } = useQuery({
    queryKey: ["get_team_downline_production"],
    queryFn: async () => {
      // Admin-gated RPC — ordering (team_ap_mtd DESC) is applied server-side.
      const { data, error } = await supabase.rpc(
        "get_team_downline_production" as never,
      );
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
    refetchInterval: 300_000,
    staleTime: 60_000,
  });

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <GitBranch className="h-5 w-5" /> Team Hierarchy
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  // Feed-error, never a fake all-clear. If the admin-gated RPC read fails the owner
  // must see "unavailable", not "0 recruiters / $0 team MTD / No recruiters yet" — a
  // confident zero on a producing team is the fake-success lie this card would
  // otherwise tell on the command center (MP-WIB-TEAM-HIERARCHY-RENDER-HEALTH).
  if (isError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <GitBranch className="h-5 w-5" /> Team Hierarchy + Downline Production
          </CardTitle>
        </CardHeader>
        <CardContent className="py-6 text-sm text-rose-500">
          Team hierarchy + downline production is temporarily unavailable. This is a
          feed error, not an empty team — don't read it as "$0 team production."
        </CardContent>
      </Card>
    );
  }

  const rows = data ?? [];
  // Filter to recruiters (anyone with direct recruits)
  const recruiters = rows.filter((r) => r.direct_recruits > 0);
  const filtered = search
    ? recruiters.filter((r) => r.name.toLowerCase().includes(search.toLowerCase()))
    : recruiters;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <GitBranch className="h-5 w-5" /> Team Hierarchy + Downline Production
          </span>
          <div className="flex items-center gap-2 text-xs">
            <Badge variant="outline" className="border-info/30 text-info">
              {recruiters.length} recruiters
            </Badge>
            <Badge variant="outline" className="border-emerald-600/40 text-emerald-400">
              {recruiters.reduce((a, r) => a + r.downline_size, 0)} total downline
            </Badge>
            <Badge variant="outline" className="border-amber-600/40 text-amber-300">
              {formatTeamScore(recruiters.reduce((a, r) => a + r.team_ap_mtd, 0))} team score MTD
            </Badge>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Filter by name (e.g. Sam, Moody, Obi...)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9"
          />
        </div>

        <div className="max-h-[480px] overflow-y-auto" tabIndex={0} role="region" aria-label="Team hierarchy">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background z-10 border-b">
              <tr className="text-xs uppercase text-muted-foreground">
                <th className="text-left p-2">Recruiter</th>
                <th className="text-right p-2 hidden sm:table-cell">Direct</th>
                <th className="text-right p-2">Downline</th>
                <th className="text-right p-2 hidden md:table-cell">Own AP MTD</th>
                <th className="text-right p-2 hidden md:table-cell">Downline score MTD</th>
                <th className="text-right p-2">Team score MTD</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.agent_id} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="p-2">
                    <div className="font-medium">{r.name}</div>
                    {r.email && (
                      <div className="text-[11px] text-muted-foreground">{r.email}</div>
                    )}
                  </td>
                  <td className="p-2 text-right tabular-nums hidden sm:table-cell">
                    {r.direct_recruits}
                  </td>
                  <td className="p-2 text-right tabular-nums">
                    <Users className="inline h-3 w-3 mr-1 text-muted-foreground" />
                    {r.downline_size}
                  </td>
                  <td className="p-2 text-right tabular-nums hidden md:table-cell">
                    {r.own_ap_mtd > 0 ? fmtMoney(r.own_ap_mtd) : "—"}
                  </td>
                  <td className="p-2 text-right tabular-nums hidden md:table-cell">
                    {formatTeamScore(r.downline_ap_mtd)}
                  </td>
                  <td className="p-2 text-right tabular-nums font-bold">
                    {formatTeamScore(r.team_ap_mtd)}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-muted-foreground">
                    {search ? "No recruiter matches that name." : "No recruiters yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
