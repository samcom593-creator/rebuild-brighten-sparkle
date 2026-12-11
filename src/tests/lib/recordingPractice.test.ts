import { expect, it } from "vitest";
import { practiceTopics } from "@/lib/recordingPractice";

it("counts distinct transcribed Galaxy calls and selects the first matching example", () => {
  const call = { call_id: "a", source: "galaxy_dialer", transcript: [{ text: "Too expensive" }, { text: "I can't afford it" }] };
  const result = practiceTopics([call, call, { ...call, call_id: "b", transcript: null }, { ...call, source: "readymode", call_id: "c" }, { ...call, call_id: "d", transcript: [{ text: "Hello" }] }]);
  expect(result.reviewed).toBe(2);
  expect(result.topics.map(t => [t.id, t.count, t.callId])).toEqual([["price_cant_afford", 1, "a"]]);
});
