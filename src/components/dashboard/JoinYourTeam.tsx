import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, Headphones, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

/**
 * MP-342: the Slack link, somewhere a new hire can actually find it.
 *
 * New hires reported they could not find the community. The invite existed only
 * inside one onboarding email, and the Getting Started checklist had a "Joined
 * team Slack" task with NO link attached to it.
 *
 * Discord hosts live training and dial blocks. Slack is for written follow-up.
 * This removes the reliance on finding the original onboarding email.
 *
 * Renders only while onboarding is still in progress, so it disappears once
 * someone is established rather than becoming permanent dashboard clutter.
 */
const JOINED_STAGES = new Set(["live", "producing", "evaluated"]);

interface AgentSlackRow {
  onboarding_stage: string | null;
  slack_joined_at: string | null;
}

export function JoinYourTeam() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const queryKey = ["join-your-team", user?.id] as const;

  const { data } = useQuery({
    queryKey,
    enabled: Boolean(user?.id),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [settings, agent] = await Promise.all([
        supabase.from("system_settings").select("key,value").in("key", ["slack_community_invite_url", "discord_invite_url"]),
        // slack_joined_at is newer than the generated types.
        looseSupabase
          .from<AgentSlackRow>("agents")
          .select("onboarding_stage, slack_joined_at")
          .eq("user_id", user!.id)
          .limit(1),
      ]);
      const links = new Map((settings.data ?? []).map((setting) => [setting.key, String(setting.value ?? "").trim()]));
      const slack = links.get("slack_community_invite_url") ?? "";
      const discord = links.get("discord_invite_url") ?? "";
      const row = (agent.data ?? [])[0] ?? null;
      return {
        slack,
        discord,
        stage: String(row?.onboarding_stage ?? ""),
        joined: Boolean(row?.slack_joined_at),
        isAgent: Boolean(row),
      };
    },
  });

  if (!data || !data.isAgent || JOINED_STAGES.has(data.stage)) return null;
  const needsSlack = Boolean(data.slack) && !data.joined;

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">Join your team</p>
          <p className="text-[12px] text-muted-foreground">
            Find your training and turn on reminders here. Use Discord for live sessions and Slack for written follow-up.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {data.discord && (
            <Button asChild size="sm">
              <a href={data.discord} target="_blank" rel="noopener noreferrer">
                <Headphones className="mr-1.5 h-4 w-4" aria-hidden />Join Discord
              </a>
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <Link to="/dashboard/training">Open training</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/dashboard/settings/notifications"><Bell className="mr-1.5 h-4 w-4" aria-hidden />Reminder settings</Link>
          </Button>
          {needsSlack && (
            <>
              <Button asChild size="sm" variant="outline">
                {/* Invite links leave the app, so they are real anchors, not router links. */}
                <a href={data.slack} target="_blank" rel="noopener noreferrer">
                  <Users className="mr-1.5 h-4 w-4" />Join Slack
                </a>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  const { error } = await looseSupabase.rpc("mark_slack_joined");
                  setBusy(false);
                  if (error) {
                    toast.error(`Could not save that: ${error.message}`);
                    return;
                  }
                  toast.success("Marked as joined. See you in Slack.");
                  void queryClient.invalidateQueries({ queryKey });
                }}
              >
                <Check className="mr-1.5 h-4 w-4" />I joined Slack
              </Button>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
