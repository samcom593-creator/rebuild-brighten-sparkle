import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { discordDealBoard, firstDealEmail, slackDealBoard } from "./daily-deal-board.ts";

const sale = { name: "Jordan <A>", ap: 1400.24 };
const board = { day: "2026-12-16", first: true, sale, totalDeals: 1, totalAP: sale.ap, leaders: [{ ...sale, deals: 1 }] };

Deno.test("daily boards show one team bonus and keep premium figures out of both channels", () => {
  assert(slackDealBoard(board).includes("First deal of the day: Jordan &lt;A&gt;"));
  assert(slackDealBoard(board).includes("$11,400 team award · 1 agent on the board"));
  assert(!slackDealBoard(board).includes("Just posted"));
  const leaders = Array.from({ length: 8 }, (_, i) => ({ name: `Producer ${i + 1}`, ap: i === 7 ? 2590.07 : 4999.99, deals: 2 }));
  const later = { ...board, first: false, opener: sale, sale: { name: "Taylor", ap: 30 }, totalAP: 37590, totalDeals: 16, leaders, week: { totalAP: 58977.72, agentCount: 13 }, month: { totalAP: 88123.45, agentCount: 17 } };
  const slack = slackDealBoard(later);
  const discord = discordDealBoard(later);
  const summary = "$47,590 team award · 8 agents on the board";
  assert(slack.includes(summary) && slack.includes("Just posted: Taylor"));
  assertEquals(discord.payload.embeds[0].footer.text, summary);
  assertEquals(discord.payload.allowed_mentions.parse, []);
  assertEquals(slackDealBoard(later), slack);
  assertEquals(later.totalAP, 37590);
  assertEquals(discord.payload.embeds[0].fields?.map(f => f.name), ["Week to date", "Month to date"]);
  assert(!slackDealBoard(board).includes("sold this month"));
  assertEquals(discordDealBoard(board).payload.embeds[0].fields, undefined);
  for (const output of [slack, JSON.stringify(discord.payload)]) {
    assert(!/points|annual premium|\bAP\b|37,590/.test(output));
    assertEquals(output.match(/\$[\d,]+/g)?.sort(), ["$47,590", "$68,978", "$98,123"]);
    assert(output.includes("8. Producer 8"));
    assert(output.includes("$68,978 team award · 13 agents on the board sold this week"));
    assert(output.includes("$98,123 team award · 17 agents on the board sold this month"));
  }
  assert(slackDealBoard({ ...board, totalAP: 0, leaders: [] }).includes("$10,000 team award · 0 agents on the board"));
  assert(firstDealEmail(board.day, sale).html.includes("Jordan &lt;A&gt;"));
  assert(firstDealEmail(board.day, sale).text.includes("$1,400.24"));
});

Deno.test("a long Discord attachment includes the last producer and only the team award", async () => {
  const leaders = Array.from({ length: 220 }, (_, i) => ({ name: "Sample Producer " + (i + 1), ap: 100, deals: 1 }));
  const result = discordDealBoard({ ...board, leaders, totalAP: 22000, totalDeals: 220, week: { totalAP: 25000, agentCount: 230 }, month: { totalAP: 90000, agentCount: 260 } });
  assert(result.payload.embeds[0].description.length <= 4096);
  const attachment = await result.attachments![0].blob.text();
  assert(attachment.includes("220. Sample Producer 220") && attachment.includes("$32,000 team award · 220 agents on the board"));
  assert(attachment.includes("$35,000 team award · 230 agents on the board sold this week"));
  assert(attachment.includes("$100,000 team award · 260 agents on the board sold this month"));
  assert(!/points|annual premium|\bAP\b/.test(attachment));
  assertEquals(attachment.match(/\$/g)?.length, 3);
});
