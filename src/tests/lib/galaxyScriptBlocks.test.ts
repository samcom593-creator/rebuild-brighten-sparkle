import { describe, expect, it } from "vitest";
import { approvedScriptSteps } from "@/lib/galaxyDialer";
import { blockWords, fillKey, jumpStepIndex, scriptBlocks, scriptPieces, scriptWords, type ScriptBlock } from "@/lib/galaxyScriptBlocks";

// The approved script is private and never stored in this repository. This made-up script uses every shape it has:
// headings the step cutter knows, branches, bracketed directions and fill-ins, ALL-CAPS orders, a fill-in form, a
// cheat sheet, vertical tabs, dot-only filler lines and a long run of spaces standing for a second column.
const SAMPLE = [
  "INTRO ",
  "Hi [Client Name]??",
  "It's (Agent name), the (state) office… ",
  "Quick question ---- ( smile ) ",
  " GO HERE IF THEY STALL!!!!                                                  ,Who is this? : Just checking I have ( Say full name ) right..... OKAY???",
  "IF YES: Great, that matches the file..",
  "",
  "NO:  Does anyone at home handle it??",
  "If No; Ok no problem at all.",
  "(Beneficiary) (Get The Name)",
  "( Let them explain it in their own words )",
  "TRANSITION TO MEDICAL",
  "",
  "MEDICAL",
  "Begin to save info inside the app",
  "Just to confirm the address is still ( address ) right ",
  "\u000bOk so what do you spend each month?\u000b(client answers)",
  "( Rent, car, phone ",
  "(If yes: Are you trying to quit?)",
  "     .     .                                .     ",
  "Ok perfect [Client Name] so right now I'm checking all",
  "",
  "carriers to find the best rate for (beneficiary).",
  "PITCH CHEAT SHEET",
  "IF UNDER 40K: FINAL EXPENSE INFLATION",
  "Small plan - 10k",
  "Bigger plan - 20 to 25k",
  "NOW GO AHEAD AND WRITE THAT DOWN (coverage amt and price)",
  "(BUILD MORE RAPPORT HERE, DO NOT RUSH THIS PART)",
  "Contact#1 ",
  "Name:",
  "Phone #: Use the lookup",
  "DOB: ",
  "OR",
  "Card #:",
  "Ok I will reach out to Beneficiary(s), on (whenever you plan on calling). That payout is ( $22,000) or (55) a month.",
  "",
].join("\n");

const kinds = (blocks: ScriptBlock[]) => blocks.map((b) => b.kind);
const text = (b: ScriptBlock) => b.pieces.map((p) => p.text).join("");

describe("galaxyScriptBlocks", () => {
  it("never changes, drops or reorders a word, step by step and in total", () => {
    const steps = approvedScriptSteps(SAMPLE);
    expect(steps.map((s) => s.title)).toEqual(["INTRO", "MEDICAL"]);
    let total = 0;
    for (const s of steps) {
      const words = blockWords(scriptBlocks(s.text, s.title));
      expect(words).toEqual(scriptWords(s.text));
      total += words.length;
    }
    expect(total).toBe(scriptWords(SAMPLE).length);
    // Objection cards go through the same layout with no heading.
    const card = "Totally fair.\n\nIF PRICE: Let's look at a smaller one (pause)\nWhat matters most to you?";
    expect(blockWords(scriptBlocks(card))).toEqual(scriptWords(card));
  });

  it("tells spoken lines from branches, orders, directions, forms and headings", () => {
    const [intro, medical] = approvedScriptSteps(SAMPLE).map((s) => scriptBlocks(s.text, s.title));
    expect(kinds(intro)).toEqual(["heading", "say", "say", "say", "do", "branch", "branch", "branch", "branch", "cue", "cue", "do"]);
    expect(intro[5]).toMatchObject({ kind: "branch", label: "Who is this?" });
    expect(text(intro[5])).toMatch(/^Just checking I have/);
    expect(intro[6]).toMatchObject({ label: "IF YES", gap: false });
    expect(intro[7]).toMatchObject({ label: "NO", gap: true });
    expect(intro[8]).toMatchObject({ label: "If No" });
    expect(intro[11]).toMatchObject({ kind: "do", jump: "MEDICAL" });

    expect(medical[0].kind).toBe("heading");
    const byText = (t: string) => medical.find((b) => text(b).includes(t));
    const form = (label: string) => medical.find((b) => (b.fields ?? []).some((f) => f.label === label));
    expect(byText("Begin to save")?.kind).toBe("cue");
    expect(byText("(client answers)")?.kind).toBe("cue");
    expect(byText("Rent, car")?.kind).toBe("cue");
    expect(byText("Are you trying to quit?")).toMatchObject({ kind: "branch", label: "If yes" });
    expect(byText("PITCH CHEAT SHEET")?.kind).toBe("sub");
    expect(byText("FINAL EXPENSE INFLATION")).toMatchObject({ kind: "branch", label: "IF UNDER 40K", jump: "FINAL EXPENSE INFLATION" });
    expect(byText("Small plan")?.kind).toBe("note");
    expect(byText("WRITE THAT DOWN")?.kind).toBe("do");
    expect(byText("BUILD MORE RAPPORT")?.kind).toBe("do");
    expect(byText("Contact#1")?.kind).toBe("sub");
    expect(medical.find((b) => text(b) === "OR")?.kind).toBe("sub");
    expect(form("Name")?.fields).toEqual([{ label: "Name", hint: "" }, { label: "Phone #", hint: "Use the lookup" }, { label: "DOB", hint: "" }]);
    expect(form("Card #")?.fields).toEqual([{ label: "Card #", hint: "" }]);
    // Dot-only filler lines leave nothing behind.
    expect(medical.every((b) => text(b).replace(/[.\s]/g, "") !== "" || (b.fields?.length ?? 0) > 0)).toBe(true);
  });

  it("joins a sentence the page broke in two, and only that", () => {
    const medical = scriptBlocks(approvedScriptSteps(SAMPLE)[1].text, "MEDICAL");
    expect(medical.some((b) => text(b).includes("checking all carriers to find the best rate"))).toBe(true);
    const two = scriptBlocks("Who should be in charge of this, a spouse\nAnd what was their name?");
    expect(two).toHaveLength(2);
  });

  it("marks fill-ins and directions inside a line without moving a character", () => {
    const line = "Hey (clients name) can you do me a favor ( Wait for response ) about [Client Name] and Beneficiary(s)";
    const pieces = scriptPieces(line);
    expect(pieces.map((p) => p.text).join("")).toBe(line);
    expect(pieces.filter((p) => p.kind === "fill").map((p) => [p.text, p.fill])).toEqual([["(clients name)", "client"], ["[Client Name]", "client"]]);
    expect(pieces.filter((p) => p.kind === "cue").map((p) => p.text)).toEqual(["( Wait for response )"]);
    const kindOf = (b: string) => scriptPieces(`x ${b} y`).find((p) => p.text === b)?.kind;
    for (const fill of ["( price )", "($25,000)", "(55)", "(Carrier)", "(ROUTING NUMBER)", "( policy amount )", "(whenever you plan on calling)", "(resay their reason: a/b)"]) {
      expect(kindOf(fill), fill).toBe("fill");
    }
    for (const cue of ["(Get The Name)", "(coverage amt and price)", "( IF NO LOOP )", "(9 digits)", "(client answers)", "(shocked)"]) {
      expect(kindOf(cue), cue).toBe("cue");
    }
    expect([fillKey("Agent name"), fillKey("Your Name"), fillKey(" Say full name "), fillKey("state"), fillKey("CLIENT"), fillKey("beneficiary")])
      .toEqual(["agent", "agent", "name", "state", "client", undefined]);
  });

  it("finds the step a line sends the agent to", () => {
    const titles = ["INTRO", "IF NO (Still Open):", "FINAL EXPENSE INFLATION PITCH", "MEDICAL"];
    expect(jumpStepIndex("MEDICAL", titles)).toBe(3);
    expect(jumpStepIndex("if no", titles)).toBe(1);
    expect(jumpStepIndex("FINAL EXPENSE INFLATION", titles)).toBe(2);
    expect(jumpStepIndex("NOWHERE", titles)).toBe(-1);
    expect(jumpStepIndex(undefined, titles)).toBe(-1);
    const back = scriptBlocks("Was it the new plan? (if no or idk go back to if no)");
    expect(back[0].jump).toBe("if no");
  });
});
