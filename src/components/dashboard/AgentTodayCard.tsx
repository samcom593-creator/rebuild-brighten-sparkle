import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarCheck, CheckCircle2, Flame, Sunrise, Video } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useCheckinToday } from "@/hooks/useCheckinToday";
import { useRolePreview } from "@/hooks/useRolePreview";
import {
  HUDDLE_CHANNEL_URL, OPEN_CHECKIN_EVENT, firstWeekPlan, nextHuddle, streakLabel, weekendLine,
} from "@/lib/agentRhythm";

/** Re-render once a minute so the huddle countdown stays true. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

const isExternal = (href: string) => /^https:\/\//i.test(href);

function StepLink({ href, children }: { href: string; children: React.ReactNode }) {
  return isExternal(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline">{children}</a>
    : <Link to={href} className="hover:underline">{children}</Link>;
}

/**
 * Agent Home "Today" (Sam 2026-12-18, directive 8): the weekday 10:00 AM Central Slack huddle with a
 * join button, today's check-in state, and for a hire's first 7 days a plan that carries them into
 * Monday. Weekends show the self-paced Saturday power hour unless system_settings names a scheduled
 * session (weekend_session_title / weekend_session_url). Positive-only: no counts, no misses.
 */
export function AgentTodayCard() {
  const { isPreviewing } = useRolePreview();
  const { data: s } = useCheckinToday(!isPreviewing);
  const now = useMinuteClock();
  if (isPreviewing || !s?.eligible) return null;

  const huddle = nextHuddle(now);
  const streak = streakLabel(s.streak);
  const weekend = s.weekendTitle ? { title: s.weekendTitle, url: s.weekendUrl } : undefined;
  const plan = firstWeekPlan(s.hireDay, s.day, s.licensed, weekend);
  const weekendRow = plan ? null : weekendLine(now, s.licensed, weekend);
  const huddleUrl = s.huddleUrl || HUDDLE_CHANNEL_URL;

  return (
    <Card className="border-primary/30 bg-primary/5" data-testid="agent-today-card">
      <CardContent className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Video className="h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              Team huddle · {huddle.label}{huddle.countdown ? ` · ${huddle.countdown}` : ""}
            </p>
            <p className="text-xs text-muted-foreground">Weekdays in Slack #general. Camera on, be early.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" className="min-h-11">
              <a href={huddleUrl} target="_blank" rel="noopener noreferrer">Join the huddle</a>
            </Button>
            {s.slackInviteUrl && (
              <Button asChild size="sm" variant="outline" className="min-h-11">
                <a href={s.slackInviteUrl} target="_blank" rel="noopener noreferrer">New to Slack? Join</a>
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border/60 pt-3">
          {s.done
            ? <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" aria-hidden />
            : <Sunrise className="h-5 w-5 shrink-0 text-primary" aria-hidden />}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              {s.done ? "Checked in. Today's targets are set." : "Morning check-in: set today's targets before the huddle."}
            </p>
            {streak && (
              <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-primary">
                <Flame className="h-3.5 w-3.5" aria-hidden /> {streak}
              </p>
            )}
          </div>
          {!s.done && (
            <Button size="sm" className="min-h-11" onClick={() => window.dispatchEvent(new Event(OPEN_CHECKIN_EVENT))}>
              Check in
            </Button>
          )}
        </div>

        {plan && (
          <div className="border-t border-border/60 pt-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CalendarCheck className="h-4 w-4 text-primary" aria-hidden /> {plan.title}
              <span className="text-xs font-normal text-muted-foreground">{plan.subtitle}</span>
            </p>
            <ol className="mt-2 space-y-1.5">
              {plan.steps.map((step) => (
                <li key={step.day} className={`text-xs ${step.isToday ? "text-foreground" : "text-muted-foreground"}`}>
                  <span className="font-semibold">{step.when}:</span>{" "}
                  <StepLink href={step.href}>{step.text}</StepLink>
                </li>
              ))}
            </ol>
          </div>
        )}

        {weekendRow && (
          <p className="border-t border-border/60 pt-3 text-xs text-muted-foreground">
            <CalendarCheck className="mr-1.5 inline h-4 w-4 text-primary" aria-hidden />
            <StepLink href={weekendRow.href}>{weekendRow.text}</StepLink>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
