import assert from "node:assert/strict";
import test from "node:test";
import { assertAwardPresentation, producerAwards, weeklyTeamAwards, weekEnding } from "./award-wall-recognition.mjs";
const person = (id, deals, ap) => ({ id, deals, ap, name: id });

test("the first sale opens both awards, then the lead can move", () => {
  const first = person("first", 1, 1200);
  const opener = { id: first.id, ap: 1200 };
  assert.deepEqual(producerAwards([first], opener).map(a => a.kind), ["first", "producer"]);
  const next = person("new leader", 1, 2200);
  assert.deepEqual(producerAwards([next, first], opener).map(a => [a.award, a.producer.id]), [
    ["First Deal of the Day", first.id], ["Top Producer", next.id], ["Daily Achievement", first.id],
  ]);
});
test("awards ties and attributes highlights by individual totals", () => {
  const ranked = [person("one",5,8077.08),person("two",4,8077.08),person("three",3,4314),person("four",2,1900)];
  const cards = producerAwards(ranked, {id:"three",ap:1393.8});
  assert.deepEqual(cards.map(a => a.award), ["First Deal of the Day","Co-Top Producer","Co-Top Producer","Above & Beyond","Daily Achievement"]);
  assert.deepEqual(cards.filter(a => a.video).map(a => a.producer.id), ["one","two"]);
  assert.equal(cards[0].opener.ap,1393.8);
});
test("recognizes deal volume regardless of leaderboard position", () => {
  const ranked = Array.from({length:8}, (_,i) => person(String(i), 1, 5000-i));
  ranked.push(person("volume",5,1500));
  assert.equal(producerAwards(ranked, null).find(a => a.producer.id === "volume").video,true);
  assert.deepEqual(producerAwards([], null),[]);
});

test("the weekly team award counts the bonus once and distinguishes actual posted premium", () => {
  const award = posted => weeklyTeamAwards(posted, 10_000, {total: 0, licensed: 0});
  assert.equal(award(89_999.99)[0].title, "Team production");
  assert.equal(award(89_999.99)[0].detail, "");
  assert.equal(award(90_000)[0].detail, "Six-figure week");
  assert.equal(award(96_361.56)[0].value, "$106,361.56");
  assert.doesNotMatch(JSON.stringify(award(96_361.56)), /bonus|cushion|adjustment|posted annual premium/i);
  assert.equal(award(99_999.99).length, 1);
  assert.equal(award(100_000)[1].title, "$100,000 Posted in One Week");
});
test("sixteen verified hires earns the weekly award even without production", () => {
  assert.deepEqual(weeklyTeamAwards(0, 10_000, { total: 15, licensed: 15 }), []);
  const [earned] = weeklyTeamAwards(0, 10_000, { total: 16, licensed: 8 });
  assert.equal(earned.title, "16 Hires in One Week");
  assert.equal(earned.detail, "8 licensed");
});
test("the edition date is Sunday for every Phoenix date in the same week", () => {
  for (const day of ["2026-11-30", "2026-12-04", "2026-12-06"]) assert.equal(weekEnding(day), "2026-12-06");
  assert.equal(weekEnding("2026-12-07"), "2026-12-13");
  assert.equal(weekEnding("2026-12-31"), "2027-01-03");
});

test("downloadable awards reject internal calculation notes and accept earned milestones", () => {
  for (const phrase of ["Team award includes $10,000 bonus", "$10,000.00 team bonus", "Cushion of $10K"]) {
    assert.throws(() => assertAwardPresentation(phrase));
  }
  assert.doesNotThrow(() => assertAwardPresentation("$108,594.64 team award · $10,000 personal production milestone"));
});
