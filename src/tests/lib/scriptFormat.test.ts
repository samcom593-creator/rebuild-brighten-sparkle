import { describe, expect, it } from "vitest";
import { normalizeScript, parseScript, scriptSections, tokenizeScriptLine } from "@/lib/scriptFormat";

// Same shape as the scripts pasted from Google Docs (vertical tabs, 150-space runs, stray dots, caps headings).
// The words are made up: the real scripts live only in sales_scripts.
const DOC = [
  "INTRO ",
  "Hey [Client Name]??",
  "Its (Agent name), (state) benefits coordinator… ",
  " GO HERE IF ANY PUSH BACK!!!!" + " ".repeat(150) + ",What is this about? : Let me make sure I have the right person.",
  "IF YES: Great, that matches what we have.",
  "",
  "NO:  Do you have family who served??",
  "",
  "Needs Analysis ",
  "(Beneficiary) (Get The Name)",
  "( Make them explain their need )",
  "TRANSITION TO MEDICAL",
  "(IF YES prospect Already Has Coverage)",
  "< 2 YEARS (IF policy is less than 2 years old):",
  "(55) a month, that's a whole lot better RIGHT?  ( IF NO LOOP )",
  "     .     .          .",
  "MEDICAL\vDEEP DIVE:\vOk so how much do you spend every month?\v(client answers)",
  "SOCIAL (stay slow and calm)",
  "",
  "Beneficiary#1 ",
  "Name:",
  "Phone #: Use a lookup site",
  "DOB: ",
  "",
  "Solidification",
  "Alright, (Client Name), everything is locked in.",
].join("\n");

describe("call script formatting", () => {
  it("cleans the doc paste without changing the words", () => {
    const text = normalizeScript(DOC);
    expect(text).not.toMatch(/\v| {2,}/);
    expect(text).not.toMatch(/^\s*[.\s]+$/m);
    expect(text).toContain("Ok so how much do you spend every month?");
    expect(text).toContain("What is this about? : Let me make sure I have the right person.");
  });

  it("finds the sections an agent jumps between", () => {
    const sections = scriptSections(parseScript(DOC)).map((s) => s.text);
    expect(sections).toEqual(["Intro", "Needs Analysis", "Medical", "Deep Dive", "Social", "Beneficiary#1", "Solidification"]);
    expect(scriptSections(parseScript(DOC)).find((s) => s.text === "Social")?.note).toBe("stay slow and calm");
  });

  it("marks branches, directions, cues and fill-in fields", () => {
    const blocks = parseScript(DOC);
    const of = (kind: string) => blocks.filter((b) => b.kind === kind);
    expect(of("branch")).toEqual(expect.arrayContaining([
      { kind: "branch", label: "GO HERE IF ANY PUSH BACK", text: "What is this about? : Let me make sure I have the right person." },
      { kind: "branch", label: "IF YES", text: "Great, that matches what we have." },
      { kind: "branch", label: "NO", text: "Do you have family who served??" },
      { kind: "branch", label: "IF YES prospect Already Has Coverage", text: "" },
      { kind: "branch", label: "< 2 YEARS (IF policy is less than 2 years old)", text: "" },
    ]));
    expect(of("direction")).toEqual(expect.arrayContaining([
      { kind: "direction", text: "Beneficiary · Get The Name" },
      { kind: "direction", text: "Make them explain their need" },
      { kind: "direction", text: "client answers" },
    ]));
    expect(of("cue")).toEqual([{ kind: "cue", text: "TRANSITION TO MEDICAL" }]);
    expect(of("field").map((b) => b.kind === "field" && b.label)).toEqual(["Name", "Phone #", "DOB"]);
    // a spoken line that opens with a number in parentheses stays a spoken line
    expect(blocks).toContainEqual({ kind: "line", text: "(55) a month, that's a whole lot better RIGHT? ( IF NO LOOP )" });
  });

  it("fills in the client's and agent's names where the script asks for them", () => {
    const tokens = tokenizeScriptLine("Hey [Client Name]?? Its (Agent name), (state) coordinator ( SOUND concerned )", { client: "Mary", agent: "Sam" });
    expect(tokens).toEqual([
      { kind: "text", text: "Hey " },
      { kind: "client", text: "Mary" },
      { kind: "text", text: "?? Its " },
      { kind: "agent", text: "Sam" },
      { kind: "text", text: ", " },
      { kind: "slot", text: "state" },
      { kind: "text", text: " coordinator " },
      { kind: "note", text: "SOUND concerned" },
    ]);
    expect(tokenizeScriptLine("Alright, (Client Name), done.")).toContainEqual({ kind: "slot", text: "Client Name" });
  });

  it("leaves a short plain answer as plain lines", () => {
    const blocks = parseScript("I hear you.\n\nMost people say that before they see the price.");
    expect(blocks.map((b) => b.kind)).toEqual(["line", "gap", "line"]);
  });
});
