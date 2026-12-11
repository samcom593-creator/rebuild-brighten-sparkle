import { expect, it } from "vitest";
import { dialerPoints } from "@/lib/dialerPoints";

it("caps activity points and keeps the highest tier tied to production", () => {
  const active = { dials: 500, convos: 100, deals: 0 };
  expect(dialerPoints(active)).toMatchObject({ total: 70, next: { name: "Top gear" } });
  expect(dialerPoints({ ...active, deals: 1 })).toMatchObject({ total: 120, level: { name: "Top gear" }, next: undefined });
});
it("shows a fresh daily target and waits for five attempts before awarding volume", () => {
  expect(dialerPoints({ dials: 4, convos: 0, deals: 0 })).toMatchObject({ total: 0, next: { at: 10 } });
  expect(dialerPoints({ dials: 5, convos: 0, deals: 0 }).total).toBe(1);
});
