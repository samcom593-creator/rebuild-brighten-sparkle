import { Snowflake } from "lucide-react";
import { useBusinessToday } from "@/hooks/useBusinessToday";

const dateLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  weekday: "long",
  timeZone: "UTC",
});

// Phones show the short form so the date chip leaves room for the four links in the same row.
const shortLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", weekday: "short", timeZone: "UTC" });

export function DecemberWorkspaceDate() {
  const today = useBusinessToday();
  if (today.slice(5, 7) !== "12") return null;

  return (
    <div className="galaxy-december-date">
      <Snowflake size={16} aria-hidden="true" />
      <time dateTime={today}>
        <span className="galaxy-december-date__full">{dateLabel.format(new Date(`${today}T12:00:00Z`))}</span>
        <span className="galaxy-december-date__short">{shortLabel.format(new Date(`${today}T12:00:00Z`))}</span>
      </time>
      <span className="galaxy-december-stripes" aria-hidden="true" />
    </div>
  );
}
