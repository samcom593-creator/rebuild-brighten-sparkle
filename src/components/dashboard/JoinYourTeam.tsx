import { useQuery } from "@tanstack/react-query";
import { Bell, Headphones } from "lucide-react";
import { Link } from "react-router-dom";

import { SlackCompanyHubLink } from "@/components/recruiting/SlackJoinCard";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/hooks/useAuth";
import { useTeamHuddle } from "@/hooks/useTeamHuddle";
import { supabase } from "@/integrations/supabase/client";
import { teamHuddleSentence } from "@/lib/teamHuddle";

const ESTABLISHED_STAGES = new Set(["live", "producing", "evaluated"]);

export function JoinYourTeam({ agentId }: { agentId?: string } = {}) {
  const { user } = useAuth();
  const { huddle } = useTeamHuddle();
  const { data } = useQuery({
    queryKey: ["join-your-team", user?.id, agentId],
    enabled: Boolean(user?.id),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const ownAgent = supabase.from("agents")
        .select("id,onboarding_stage")
        .eq("user_id", user!.id)
        .eq("status", "active")
        .is("canonical_agent_id", null)
        .not("is_deactivated", "is", true)
        .not("is_inactive", "is", true);
      const { data: agents, error } = await (agentId ? ownAgent.eq("id", agentId) : ownAgent)
        .order("created_at", { ascending: true })
        .limit(1);
      if (error) throw error;
      const agent = agents?.[0];
      if (!agent || ESTABLISHED_STAGES.has(agent.onboarding_stage ?? "")) return null;

      const { data: settings } = await supabase.from("system_settings")
        .select("value")
        .eq("key", "discord_invite_url")
        .limit(1);
      return { discord: String(settings?.[0]?.value ?? "").trim() };
    },
  });

  if (!data) return null;

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">Training and team access</p>
          <p className="text-xs text-muted-foreground">
            {teamHuddleSentence(huddle)} Use Discord for training sessions and Slack for everything written.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button asChild size="sm" className="min-h-11">
            <Link to="/dashboard/training">Open training</Link>
          </Button>
          {data.discord && (
            <Button asChild size="sm" variant="outline" className="min-h-11">
              <a href={data.discord} target="_blank" rel="noopener noreferrer">
                <Headphones className="mr-1.5 h-4 w-4" aria-hidden /> Join Discord
              </a>
            </Button>
          )}
          <SlackCompanyHubLink />
          <Button asChild size="sm" variant="outline" className="min-h-11">
            <Link to="/dashboard/settings/notifications">
              <Bell className="mr-1.5 h-4 w-4" aria-hidden /> Reminder settings
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
