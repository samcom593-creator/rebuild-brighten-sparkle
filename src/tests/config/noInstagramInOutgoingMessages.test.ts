// Sam 2026-12-23: "it's literally telling people to follow my IG without even giving them an IG."
// Both Instagram accounts are disabled (Dec 2026). The licensed "book your interview" email signed off
// with "Instagram @sell4daddy", and the DM brain answered "hit me on ig, i'm on there all day".
// No message a recruit, client or agent receives may point at Instagram until Sam says an account is back.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(process.cwd(), "supabase/functions");
// Functions that only talk TO Instagram's API or to Sam about Instagram, never to a recruit about it.
const SKIP = /^(instagram-|ig-|_shared\/instagram-|cron-inbound-brain-health|brand-metrics-ingest|test-email-flows)/;
// A profile link (not the Instagram API host, not Sam's own inbox link in alerts to him), "ig's @handle" / "Instagram @handle", or a line sending people there.
const POINTS_AT_INSTAGRAM =
  /(?<!graph\.)instagram\.com\/(?!direct)\w+|\b(ig|insta|instagram)('s|:)?\s+@\w+|hit me on ig|(follow|dm|message|find) (me|us|sam) on (ig|insta|instagram)\b|Instagram \$\{/i;

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

describe("outgoing messages never point at Instagram", () => {
  it("no edge function hands out an Instagram handle or tells anyone to go there", () => {
    const hits: string[] = [];
    for (const file of files(ROOT)) {
      const rel = file.slice(ROOT.length + 1);
      if (SKIP.test(rel)) continue;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (POINTS_AT_INSTAGRAM.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
