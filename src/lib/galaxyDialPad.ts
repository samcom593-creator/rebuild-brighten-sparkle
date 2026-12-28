import { formatPhoneDisplay } from "@/lib/phone";
/** Helpers for the call screen's dial pad (type a number, call someone back). */

/** Ten digits a US number can have, or null. A leading 1 is dropped. */
export function typedPhone10(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : null;
}

export function agoLabel(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

const RESULTS: Record<string, { text: string; tone: "win" | "warm" | "plain" | "cut" }> = {
  SALE: { text: "Sold", tone: "win" },
  CALLBK: { text: "Asked for a call back", tone: "warm" },
  NI: { text: "Not interested", tone: "plain" },
  A: { text: "Voicemail", tone: "plain" },
  N: { text: "No answer", tone: "plain" },
  DAIR: { text: "Dead air", tone: "plain" },
  DC: { text: "Bad number", tone: "plain" },
  ERI: { text: "Call cut off", tone: "cut" },
};

/** The agent's own saved outcome for a call in their call log, with the talk time when it was a real conversation. */
export function callResultLabel(status: string | null, talkSeconds: number | null): { text: string; tone: "win" | "warm" | "plain" | "cut" } {
  const base = status ? RESULTS[status] ?? { text: status, tone: "plain" as const } : { text: "No outcome saved", tone: "cut" as const };
  if (talkSeconds && talkSeconds >= 60 && base.tone !== "cut") return { ...base, text: `${base.text} · ${Math.round(talkSeconds / 60)} min` };
  return base;
}

/** Opens the dialer with this number typed into the dial pad (My recordings "Call back", Sam 12-11). The agent still
 * taps Call, so the do-not-call check runs as for any typed number. */
export const callBackHref = (phone10: string) => `/dashboard/dialer?dial=${encodeURIComponent(phone10)}`;

/** The number a "Call back" link handed over, formatted for the dial pad, or "" when there is none. */
export function handedNumber(search: string): string {
  const raw = new URLSearchParams(search).get("dial") ?? "";
  return typedPhone10(raw) ? formatPhoneDisplay(raw) : "";
}
