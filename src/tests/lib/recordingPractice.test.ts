import { expect, it } from "vitest";
import { practiceTopics } from "@/lib/recordingPractice";

it("counts distinct transcribed Galaxy calls and selects the first matching example", () => {
  const call = { call_id: "a", source: "galaxy_dialer", transcript: [{ text: "Too expensive" }, { text: "I can't afford it" }] };
  const result = practiceTopics([call, call, { ...call, call_id: "b", transcript: null }, { ...call, source: "readymode", call_id: "c" }, { ...call, call_id: "d", transcript: [{ text: "Hello" }] }]);
  expect(result.reviewed).toBe(2);
  expect(result.topics.map(t => [t.id, t.count, t.callId])).toEqual([["price_cant_afford", 1, "a"]]);
});

it("prioritizes declined calls over frequent mentions and rehearses the declined example", () => {
  const call = (id: string, disposition: string, text: string) => ({ call_id: id, disposition, source: "galaxy_dialer", transcript: [{ text, s: 42 }] });
  const result = practiceTopics([call("1", "SALE", "Already covered"), call("2", "SALE", "Already covered"), call("3", "SALE", "Too expensive"), call("4", "NI", "That is too expensive")]);
  expect(result.topics[0]).toMatchObject({ id: "price_cant_afford", count: 2, declined: 1, callId: "4", phrase: "That is too expensive", stamp: "42" });
});
