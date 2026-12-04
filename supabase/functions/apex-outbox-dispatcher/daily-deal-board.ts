import { leaderboardAward } from "./leaderboard-score.ts";

// The same dated snapshot is rendered for both team channels. Only producer
// names, credited annual premium and counts are read from it.
interface Sale { name: string; ap: number }
interface Leader extends Sale { deals: number }
interface PeriodTotal { totalAP: number; agentCount: number }
export interface DealBoard {
  day: string;
  sale: Sale;
  first: boolean;
  opener?: Sale;
  totalDeals: number;
  totalAP: number;
  /** Older snapshots can predate either of these period totals. */
  week?: PeriodTotal;
  month?: PeriodTotal;
  leaders: Leader[];
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dashboard = "https://galaxyfinancial.org/dashboard";
const clean = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
const escapeHtml = (name: string) => name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dealCount = (n: number) => `${n} ${n === 1 ? "deal" : "deals"}`;
const dateLabel = (day: string) => new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
}).format(new Date(`${day}T12:00:00Z`));

function boardParts(board: DealBoard) {
  const opener = board.opener ?? (board.first ? board.sale : null);
  const opening = opener ? `🏆 First deal of the day: ${clean(opener.name)} · ${dollars.format(opener.ap)} AP` : "";
  const latest = board.first ? "" : `Just posted: ${clean(board.sale.name)} · ${dollars.format(board.sale.ap)} AP`;
  const title = `Daily leaderboard · ${dateLabel(board.day)}`;
  const award = leaderboardAward(board.totalAP, board.leaders.length);
  const summary = `Team deals: ${board.totalDeals} · ${dollars.format(board.totalAP)} posted AP · ${award.amount} team award (includes $10,000 bonus)`;
  const periods = [];
  for (const period of ["week", "month"] as const) {
    const total = board[period];
    if (total) periods.push({
      name: period === "week" ? "Week to date" : "Month to date",
      value: `${dollars.format(total.totalAP)} posted AP · ${leaderboardAward(total.totalAP, total.agentCount, period).summary}`,
    });
  }
  const ranks = board.leaders.map((row, i) =>
    `${i + 1}. ${clean(row.name)} · ${dealCount(row.deals)} · ${dollars.format(row.ap)} AP`);
  return { opening, latest, title, summary, periods, ranks };
}

export function slackDealBoard(board: DealBoard): string {
  const { opening, latest, title, summary, periods, ranks } = boardParts(board);
  return [escapeHtml(opening), escapeHtml(latest), `*${title}*`, ...ranks.map(escapeHtml), summary, ...periods.map(p => p.name + ": " + p.value),
    `<${dashboard}|Open production dashboard>`].filter(Boolean).join("\n");
}

export function discordDealBoard(board: DealBoard) {
  const { opening, latest, title, summary, periods, ranks } = boardParts(board);
  const literal = (s: string) => s.replace(/([\\*_`~|<>\[\]])/g, "\\$1");
  const lines = [opening, latest, "", ...ranks].map(literal);
  const rankedText = lines.join("\n").trim();
  const long = rankedText.length > 4000;
  const description = long ? [opening, latest, "Full rankings are attached."].filter(Boolean).map(literal).join("\n") : rankedText;
  const payload = {
    username: "Galaxy Financial", allowed_mentions: { parse: [] },
    embeds: [{ title, description, color: 0xc92030, url: dashboard, ...(periods.length ? { fields: periods } : {}), footer: { text: summary } }],
  };
  const attachments = long ? [{ name: `galaxy-leaderboard-${board.day}.txt`,
    blob: new Blob([[title, opening, latest, ...ranks, summary, ...periods.map(p => p.name + ": " + p.value)].filter(Boolean).join("\n")], { type: "text/plain" }) }] : undefined;
  return { payload, attachments };
}

export function firstDealEmail(day: string, sale: Sale) {
  const name = clean(sale.name);
  const date = dateLabel(day);
  const subject = `${name} put Galaxy on the board · ${date}`;
  const opening = `${name} posted the first deal of the day for Galaxy Financial: ${dollars.format(sale.ap)} in annual premium.`;
  const close = "Give them a shout in the team chat. Then grab your next dial and put your name on the board.";
  const text = [opening, close, `Open your production dashboard: ${dashboard}`, "Galaxy Financial | We Get You Paid"].join("\n\n");
  const html = `<div style="max-width:520px;font-family:Arial,sans-serif;border-top:5px solid #c92030;padding:20px">
    <p style="font-size:13px;color:#94202b">GALAXY FINANCIAL · ${date}</p><h1 style="font-size:26px;color:#161616">First deal of the day</h1>
    <p>${escapeHtml(opening)}</p><p>${close}</p><p><a href="${dashboard}">Open your production dashboard</a></p>
    <p><strong>We Get You Paid.</strong></p></div>`;
  return { subject, text, html };
}
