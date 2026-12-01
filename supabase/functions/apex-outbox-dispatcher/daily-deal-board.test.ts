import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { discordDealBoard, firstDealEmail, slackDealBoard } from "./daily-deal-board.ts";

const sale = { name: "Jordan <A>", ap: 1400.24 };
const board = { day: "2026-12-01", first: true, sale, totalDeals: 1, totalAP: sale.ap, leaders: [{ ...sale, deals: 1 }] };

Deno.test("opening and subsequent boards preserve cents and rank and prevent team pings", () => {
  assert(slackDealBoard(board).includes("First deal of the day: Jordan &lt;A&gt; · $1,400.24 AP"));
  assert(!slackDealBoard(board).includes("Just posted"));
  const later = { ...board, first: false, sale: { name: "Taylor", ap: 30 }, totalAP: 1430.24, totalDeals: 2 };
  assert(!slackDealBoard(later).includes("First deal"));
  assert(slackDealBoard({ ...later, opener: sale }).includes("Just posted: Taylor · $30.00 AP"));
  const discord = discordDealBoard(board);
  assertEquals(discord.payload.allowed_mentions.parse, []);
  assert(discord.payload.embeds[0].footer.text.includes("$1,400.24 annual premium · 1 deal"));
  assert(firstDealEmail(board.day, sale).html.includes("Jordan &lt;A&gt;"));
});

Deno.test("a long Discord leaderboard includes the last producer in the attachment", async () => {
  const leaders = Array.from({ length: 170 }, (_, i) => ({ name: "Producer " + (i + 1), ap: 100, deals: 1 }));
  const result = discordDealBoard({ ...board, leaders });
  assert(result.payload.embeds[0].description.length <= 4096);
  assert((await result.attachments![0].blob.text()).includes("170. Producer 170"));
});
