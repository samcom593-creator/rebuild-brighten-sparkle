import { addDays, format, parseISO } from "date-fns";
import { zonedWallTimeToUtc } from "@/lib/calendarTime";

interface ExportBlock {
  id: string;
  title: string;
  start_hour: number;
  end_hour: number;
  block_date: string;
  notes: string | null;
  category: string;
}

export function plannerCalendarTime(date: string, hour: number, timeZone: string) {
  const day = hour === 24 ? format(addDays(parseISO(date), 1), "yyyy-MM-dd") : date;
  const time = `${hour === 24 ? "00" : String(hour).padStart(2, "0")}:00`;
  return zonedWallTimeToUtc(day, time, timeZone).replace(/[-:]|\.\d{3}/g, "");
}

export function plannerGoogleCalendarUrl(block: ExportBlock, timeZone: string): string {
  const start = plannerCalendarTime(block.block_date, block.start_hour, timeZone);
  const end = plannerCalendarTime(block.block_date, block.end_hour, timeZone);
  const params = new URLSearchParams({
    action: "TEMPLATE", text: block.title, dates: `${start}/${end}`,
    details: block.notes ?? "", ctz: timeZone,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeICS(text: string) {
  return text.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/[;,]/g, "\\$&");
}

export function plannerICS(blocks: readonly ExportBlock[], timeZone: string): string {
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Galaxy//Calendar//EN"];
  for (const block of blocks) {
    lines.push(
      "BEGIN:VEVENT", `UID:${block.id}@galaxyfinancial.org`, `DTSTAMP:${now}`,
      `DTSTART:${plannerCalendarTime(block.block_date, block.start_hour, timeZone)}`,
      `DTEND:${plannerCalendarTime(block.block_date, block.end_hour, timeZone)}`,
      `SUMMARY:${escapeICS(block.title)}`, `CATEGORIES:${escapeICS(block.category)}`,
      `DESCRIPTION:${escapeICS(block.notes ?? "")}`, "END:VEVENT",
    );
  }
  return [...lines, "END:VCALENDAR", ""].join("\r\n");
}

// A recurrence has one stable identity per day, including after a lost save response.
export async function plannerOccurrenceId(recurringId: string, date: string) {
  const input = new TextEncoder().encode(`galaxy-planner:${recurringId}:${date}`);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input)).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
