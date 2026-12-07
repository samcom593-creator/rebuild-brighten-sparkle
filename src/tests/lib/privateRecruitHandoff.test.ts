import { describe, expect, it } from "vitest";
import { privateHandoffIntent } from "../../../supabase/functions/manychat-webhook/private-handoff";

describe("unmatched recruiting messages", () => {
  it("captures the three screenshot handoffs without marking final expense as license proof", () => {
    expect(privateHandoffIntent("I’m licensed life and health what I gotta do to work with you", false)).toBe("licensed");
    expect(privateHandoffIntent("Licensed", false)).toBe("licensed");
    expect(privateHandoffIntent("I'm a licensed producer", false)).toBe("licensed");
    expect(privateHandoffIntent("I sell final expense", false)).toBe("opportunity");
    expect(privateHandoffIntent("FE mostly", false)).toBe("opportunity");
    expect(privateHandoffIntent("202-555-0164. Can call tomorrow or text a link", false)).toBe("opportunity");
  });

  it("links a bare callback number only after recruiting context exists", () => {
    expect(privateHandoffIntent("202-555-0164", false)).toBeNull();
    expect(privateHandoffIntent("202-555-0164", true)).toBe("opportunity");
    expect(privateHandoffIntent("Yes I do.", false)).toBeNull();
    expect(privateHandoffIntent("Yes I do.", true)).toBe("opportunity");
  });

  it("respects opt-outs, private conversations and explicit license negatives", () => {
    expect(privateHandoffIntent("Stop. I'm licensed but not interested", true)).toBeNull();
    expect(privateHandoffIntent("Can we go to the gym tomorrow?", false)).toBeNull();
    expect(privateHandoffIntent("Not licensed yet. How can I join?", false)).toBe("opportunity");
  });
});
