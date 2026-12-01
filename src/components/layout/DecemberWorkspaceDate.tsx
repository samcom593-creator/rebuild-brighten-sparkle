import { Snowflake } from "lucide-react";
import { useBusinessToday } from "@/hooks/useBusinessToday";

const dateLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  weekday: "long",
  timeZone: "UTC",
});

export function DecemberWorkspaceDate() {
  const today = useBusinessToday();
  if (today.slice(5, 7) !== "12") return null;

  return (
    <div className="galaxy-december-date">
      <Snowflake size={16} aria-hidden="true" />
      <time dateTime={today}>{dateLabel.format(new Date(`${today}T12:00:00Z`))}</time>
      <span className="galaxy-december-stripes" aria-hidden="true" />
    </div>
  );
}
