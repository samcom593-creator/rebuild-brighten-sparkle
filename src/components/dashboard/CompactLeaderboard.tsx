import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Trophy, Medal, Award, Users, Flame, Zap } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { formatMetricSource, getMetricBounds, METRIC_REGISTRY } from "@/lib/metricTruth";
import { DEAL_TRUTH_STATUS_FILTER } from "@/lib/dealTruth";

interface CompactLeaderboardProps {
  currentAgentId?: string;
  className?: string;
  refreshKey?: number;
}

interface LeaderboardEntry {
  rank: number;
  agentId: string;
  name: string;
  avatarUrl?: string;
  alp: number;
  deals: number;
  isCurrentUser: boolean;
}

type Period = "day" | "week" | "month" | "last_month" | "ytd";

const getAvatarColor = (name: string) => {
  const colors = [
    "from-emerald-400 to-teal-500",
    "from-violet-400 to-purple-500",
    "from-amber-400 to-orange-500",
    "from-rose-400 to-pink-500",
    "from-info to-info",
  ];
  const index = name.split("").reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return colors[index % colors.length];
};

// Podium card for top 3
function PodiumCard({ entry, position, maxALP }: { entry: LeaderboardEntry; position: 1 | 2 | 3; maxALP: number }) {
  const positionConfig = {
    1: { 
      height: "h-36", 
      gradient: "from-amber-400 to-amber-500",
      ring: "ring-2 ring-amber-400/50",
      icon: Trophy,
      iconColor: "text-amber-400",
      label: "1ST",
      glow: "shadow-sm shadow-amber-500/20"
    },
    2: { 
      height: "h-28", 
      gradient: "from-slate-300 to-slate-400",
      ring: "ring-2 ring-slate-300/50",
      icon: Medal,
      iconColor: "text-slate-600 dark:text-slate-300",
      label: "2ND",
      glow: "shadow-md shadow-slate-400/20"
    },
    3: { 
      height: "h-24", 
      gradient: "from-amber-600 to-amber-700",
      ring: "ring-2 ring-amber-600/50",
      icon: Award,
      iconColor: "text-amber-600",
      label: "3RD",
      glow: "shadow-md shadow-amber-600/20"
    },
  };
  
  const config = positionConfig[position];
  const Icon = config.icon;
  const firstName = entry.name.split(" ")[0];
  const initials = entry.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase();
  
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: position === 1 ? 0.1 : position === 2 ? 0 : 0.2, duration: 0.4 }}
      className={cn(
        "flex flex-col items-center justify-end pb-3 px-2 rounded-md",
        "bg-white dark:bg-card  border border-border/30",
        config.height, config.ring, config.glow,
        position === 1 && "animate-rank-glow",
        entry.isCurrentUser && "ring-primary ring-2"
      )}
    >
      {/* Rank badge */}
      <div className={cn(
        "absolute -top-2 px-2 py-0.5 rounded-full text-[10px] font-black",
        ` ${config.gradient} text-white shadow-sm`
      )}>
        {config.label}
      </div>
      
      {/* Avatar */}
      <div className={cn(
        "h-10 w-10 rounded-full flex items-center justify-center text-xs font-bold text-white mb-1.5 shadow-md",
        ` ${getAvatarColor(entry.name)}`,
        position === 1 && "h-12 w-12"
      )}>
        {entry.avatarUrl ? (
          <img src={entry.avatarUrl} alt={entry.name} className="h-full w-full rounded-full object-cover" />
        ) : (
          initials
        )}
      </div>
      
      {/* Name */}
      <span className={cn(
        "text-xs font-semibold truncate max-w-full text-center",
        entry.isCurrentUser && "text-primary"
      )}>
        {firstName}{entry.isCurrentUser ? " (You)" : ""}
      </span>
      
      {/* Stats */}
      <div className="flex items-center gap-1 mt-0.5">
        <span className="text-[11px] text-muted-foreground">{entry.deals}×</span>
        <span className={cn(
          "text-sm font-bold",
          position === 1 && "text-amber-500",
          entry.isCurrentUser && position !== 1 && "text-primary"
        )}>
          ${entry.alp.toLocaleString()}
        </span>
      </div>
    </motion.div>
  );
}

// Row for positions 4+
function LeaderboardRow({ entry, index, maxALP }: { entry: LeaderboardEntry; index: number; maxALP: number }) {
  const progressPercent = maxALP > 0 ? Math.round((entry.alp / maxALP) * 100) : 0;
  const firstName = entry.name.split(" ")[0];
  const initials = entry.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase();
  
  // Deal dots (max 5 visible)
  const dealDots = Math.min(entry.deals, 5);
  
  return (
    <motion.div
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: 0.3 + index * 0.03 }}
      className={cn(
        "grid grid-cols-12 gap-2 items-center px-3 py-2 rounded-lg transition-all group",
        entry.isCurrentUser
          ? "bg-primary/10 border border-primary/30 "
          : "hover:bg-muted/40"
      )}
    >
      {/* Rank */}
      <div className="col-span-1 text-xs font-bold text-muted-foreground">
        {entry.rank}
      </div>
      
      {/* Avatar + Name */}
      <div className="col-span-5 flex items-center gap-2 min-w-0">
        <div className={cn(
          "h-7 w-7 rounded-full flex items-center justify-center text-[11px] font-bold text-foreground shrink-0",
          ` ${getAvatarColor(entry.name)}`
        )}>
          {entry.avatarUrl ? (
            <img src={entry.avatarUrl} alt={entry.name} className="h-full w-full rounded-full object-cover" />
          ) : (
            initials
          )}
        </div>
        <span className={cn(
          "text-xs font-medium truncate",
          entry.isCurrentUser && "text-primary font-semibold"
        )}>
          {firstName}{entry.isCurrentUser ? " (You)" : ""}
        </span>
      </div>
      
      {/* Deals as dots */}
      <div className="col-span-2 flex items-center gap-0.5 justify-center">
        {Array.from({ length: dealDots }).map((_, i) => (
          // stable-key-allow:decorative-dot-count — pure count-based decoration; length changes only on data refetch which fully re-mounts row
          <span key={i} className="text-primary text-[8px]">●</span>
        ))}
        {entry.deals > 5 && (
          <span className="text-[10px] text-muted-foreground ml-0.5">+{entry.deals - 5}</span>
        )}
      </div>
      
      {/* ALP with progress bar */}
      <div className="col-span-4 flex flex-col gap-0.5">
        <div className="flex items-center justify-between">
          <span className={cn(
            "text-xs font-bold",
            entry.isCurrentUser ? "text-primary" : "text-foreground"
          )}>
            ${entry.alp.toLocaleString()}
          </span>
          <span className="text-[10px] text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity">
            {progressPercent}%
          </span>
        </div>
        <Progress 
          value={progressPercent} 
          className="h-1 bg-muted/50" 
        />
      </div>
    </motion.div>
  );
}

export function CompactLeaderboard({ currentAgentId, className, refreshKey }: CompactLeaderboardProps) {
  // Sam-feedback 2026-06-01: default to month (was day). Killed Custom tab.
  const [period, setPeriod] = useState<Period>("month");
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isConnected, setIsConnected] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const fetchLeaderboard = useCallback(async () => {
    try {
      const bounds = getMetricBounds(period);

      const [{ data: production }, { data: syncRow }] = await Promise.all([
        supabase
          .from("deals")
          .select("agent_id, annual_premium, posted_at")
          .gte("posted_at", bounds.startIso)
          .lt("posted_at", bounds.endIso)
          .in("status", DEAL_TRUTH_STATUS_FILTER),
        supabase
          .from("agentlink_sync_log" as any)
          .select("finished_at, started_at")
          .eq("status", "ok")
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      const lastSync = syncRow as { finished_at?: string | null; started_at?: string | null } | null;
      setLastUpdatedAt(lastSync?.finished_at || lastSync?.started_at || null);

      if (!production || production.length === 0) {
        setEntries([]);
        setLoading(false);
        return;
      }

      const agentTotals: Record<string, { alp: number; deals: number }> = {};

      production.forEach((p: any) => {
        if (!p.agent_id) return;
        if (!agentTotals[p.agent_id]) {
          agentTotals[p.agent_id] = { alp: 0, deals: 0 };
        }
        agentTotals[p.agent_id].alp += Number(p.annual_premium || 0);
        agentTotals[p.agent_id].deals += 1;
      });

      const agentIds = Object.keys(agentTotals);
      const { data: agents } = await supabase
        .from("agents")
        .select("id, user_id, display_name")
        .in("id", agentIds);

      if (!agents) {
        setEntries([]);
        setLoading(false);
        return;
      }

      const userIdSet = new Set(agents.map((a) => a.user_id).filter(Boolean));
      const { data: allLeaderboardProfiles } = await supabase.rpc("get_leaderboard_profiles");
      const profiles = (allLeaderboardProfiles || []).filter((p: any) => userIdSet.has(p.user_id));

      // O(1) lookups instead of O(n) .find() inside .map()
      const agentById = new Map(agents.map((a) => [a.id, a]));
      const profileByUserId = new Map((profiles || []).map((p: any) => [p.user_id, p]));

      const allowedAgentIds = new Set(agents.map((a) => a.id));
      const visibleAgentIds = agentIds.filter((id) => allowedAgentIds.has(id));

      const leaderboardEntries: LeaderboardEntry[] = visibleAgentIds.map((agentId) => {
        const agent = agentById.get(agentId);
        const profile = agent?.user_id ? profileByUserId.get(agent.user_id) : undefined;
        const totals = agentTotals[agentId];

        return {
          rank: 0,
          agentId,
          name: profile?.full_name || agent?.display_name || "—",
          avatarUrl: profile?.avatar_url,
          alp: totals.alp,
          deals: totals.deals,
          isCurrentUser: agentId === currentAgentId,
        };
      });

      // Sort by ALP
      leaderboardEntries.sort((a, b) => b.alp - a.alp);
      leaderboardEntries.forEach((entry, index) => {
        entry.rank = index + 1;
      });

      setEntries(leaderboardEntries);
    } catch (error) {
      console.error("Error fetching leaderboard:", error);
    } finally {
      setLoading(false);
    }
  }, [period, currentAgentId, refreshKey]);

  useEffect(() => {
    fetchLeaderboard();
    setIsConnected(true);
  }, [fetchLeaderboard]);

  // Use shared realtime hook for instant updates
  useProductionRealtime(fetchLeaderboard, 300);

  const periodLabels: Record<Period, string> = {
    day: "Today",
    week: "This Week",
    month: "This Month",
    last_month: "Last Month",
    ytd: "Year to Date",
  };

  const top3 = entries.slice(0, 3);
  const rest = entries.slice(3);
  const maxALP = entries[0]?.alp || 0;

  return (
    <motion.div 
      className={cn(
        "bg-card/60  rounded-md border border-border/40 p-4 shadow-sm",
        className
      )}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.1 }}
    >
      {/* Header */}
      <div className="mb-4 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-sm font-bold flex items-center gap-2">
          <Flame className="h-4 w-4 text-amber-400" />
          Leaderboard
          {/* Live indicator */}
          <span className={cn(
            "flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full",
            isConnected 
              ? "bg-emerald-500/20 text-emerald-400" 
              : "bg-muted text-muted-foreground"
          )}>
            <span className={cn(
              "h-1.5 w-1.5 rounded-full",
              isConnected ? "bg-emerald-400 animate-live-pulse" : "bg-muted-foreground"
            )} />
            {isConnected ? "LIVE" : "..."}
          </span>
        </h3>
        <div className="flex min-w-0 items-center gap-1">
          <Tabs value={period} onValueChange={(v) => setPeriod(v as Period)} className="min-w-0 w-full sm:w-auto">
            <TabsList className="h-7 p-0.5 bg-muted/50">
              <TabsTrigger value="day" className="text-[11px] px-2 h-6 data-[state=active]:bg-background">Day</TabsTrigger>
              <TabsTrigger value="week" className="text-[11px] px-2 h-6 data-[state=active]:bg-background">Week</TabsTrigger>
              <TabsTrigger value="month" className="text-[11px] px-2 h-6 data-[state=active]:bg-background">Month</TabsTrigger>
              <TabsTrigger value="last_month" className="text-[11px] px-2 h-6 data-[state=active]:bg-background">Last Mo</TabsTrigger>
              <TabsTrigger value="ytd" className="text-[11px] px-2 h-6 data-[state=active]:bg-background">YTD</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>
      <p className="mb-3 text-[12px] text-muted-foreground">
        {formatMetricSource(METRIC_REGISTRY.leaderboards, lastUpdatedAt)}
      </p>

      <AnimatePresence mode="popLayout">
        {loading ? (
          <motion.div
            key="loading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="space-y-3"
          >
            {Array.from({ length: 5 }).map((_, i) => (
              // stable-key-allow:skeleton — fixed-length loader, no reorder
              <div key={i} className="animate-pulse flex items-center gap-3 py-2 px-3">
                <div className="h-7 w-7 rounded-full bg-muted" />
                <div className="flex-1 h-3 bg-muted rounded" />
                <div className="w-16 h-3 bg-muted rounded" />
              </div>
            ))}
          </motion.div>
        ) : entries.length === 0 ? (
          <motion.div
            key="empty"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="text-center py-10 text-muted-foreground"
          >
            <Users className="h-8 w-8 mx-auto mb-2 opacity-40" />
            <p className="text-sm font-medium">No production {periodLabels[period].toLowerCase()}</p>
            <p className="text-xs mt-1 opacity-60">Be the first to submit!</p>
          </motion.div>
        ) : (
          <motion.div
            key="content"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            {/* Top 3 Podium */}
            {top3.length >= 3 && (
              <div className="flex justify-center items-end gap-2 mb-4 px-2">
                <PodiumCard entry={top3[1]} position={2} maxALP={maxALP} />
                <PodiumCard entry={top3[0]} position={1} maxALP={maxALP} />
                <PodiumCard entry={top3[2]} position={3} maxALP={maxALP} />
              </div>
            )}
            
            {/* Fallback for < 3 entries */}
            {top3.length < 3 && top3.length > 0 && (
              <div className="flex justify-center gap-3 mb-4">
                {top3.map((entry, i) => (
                  <PodiumCard 
                    key={entry.agentId} 
                    entry={entry} 
                    position={(i + 1) as 1 | 2 | 3} 
                    maxALP={maxALP} 
                  />
                ))}
              </div>
            )}

            {/* Rest of leaderboard */}
            {rest.length > 0 && (
              <div className="space-y-1 max-h-[200px] overflow-y-auto scrollbar-thin pr-1">
                {rest.map((entry, index) => (
                  <LeaderboardRow 
                    key={entry.agentId} 
                    entry={entry} 
                    index={index}
                    maxALP={maxALP} 
                  />
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
