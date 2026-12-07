import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { discordDealBoard, firstDealEmail, slackDealBoard } from "./daily-deal-board.ts";

const sale = { name: "Jordan <A>", ap: 1400.24 };
const board = { day:"2026-12-16", first:true, sale, totalDeals:1, totalAP:sale.ap, leaders:[{...sale,deals:1}] };

Deno.test("team deals count policies once and every producer shows credited AP down to cents", () => {
  const later = { ...board, first:false, opener:sale, sale:{name:"Taylor",ap:800}, totalAP:2200.24, totalDeals:2,
    leaders:[{name:"Jordan",ap:1400.24,deals:2},{name:"Taylor",ap:800,deals:1}],
    week:{totalAP:58977.72,agentCount:13}, month:{totalAP:88123.45,agentCount:17} };
  const discord = discordDealBoard(later);
  for (const output of [slackDealBoard(later), JSON.stringify(discord.payload)]) {
    assert(output.includes("Team deals: 2 · Team production · $12,200.24 recognition total"));
    assert(output.includes("Jordan · 2 deals · $1,400.24 AP") && output.includes("Taylor · 1 deal · $800.00 AP"));
    assert(output.includes("Team production · $12,200.24 recognition total"));
    assert(!/bonus|cushion|adjustment/i.test(output));
    assert(output.includes("Team production · $68,977.72 recognition total") && output.includes("Team production · $98,123.45 recognition total"));
    assert(!output.includes("$2,200.24") && !output.includes("$58,977.72") && !output.includes("$88,123.45"));
    assert(!/team score|points/i.test(output));
  }
  assertEquals(discord.payload.allowed_mentions.parse, []);
  assertEquals(discord.payload.embeds[0].fields?.map(f => f.name), ["Week to date", "Month to date"]);
  assertEquals(discordDealBoard(board).payload.embeds[0].fields, undefined);
  assert(slackDealBoard(board).includes("First deal of the day: Jordan &lt;A&gt; · $1,400.24 AP"));
  assert(firstDealEmail(board.day,sale).html.includes("Jordan &lt;A&gt;"));
});

Deno.test("an oversized Discord leaderboard includes every producer, their deals and their AP in the attachment", async () => {
  const leaders = Array.from({length:220}, (_,i) => ({name:"Sample Producer "+(i+1),ap:100,deals:1}));
  const result = discordDealBoard({...board,leaders,totalDeals:220,totalAP:22000});
  assert(result.payload.embeds[0].description.length <= 4096);
  const text = await result.attachments![0].blob.text();
  assert(text.includes("220. Sample Producer 220 · 1 deal · $100.00 AP"));
  assert(text.includes("Team deals: 220 · Team production · $32,000 recognition total"));
});
