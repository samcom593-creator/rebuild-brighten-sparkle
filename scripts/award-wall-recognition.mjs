// The ranked list includes every credited producer, including those outside the seven poster slots.
export function producerAwards(ranked, opener) {
  const cards = [];
  const top = ranked[0]?.ap;
  const tied = top != null && ranked[1]?.ap === top;
  if (opener) {
    const producer = ranked.find(person => person.id === opener.id);
    if (producer) cards.push({ producer, opener, award: "First Deal of the Day", kind: "first" });
  }
  for (const producer of ranked) {
    const leader = producer.ap === top;
    const standout = producer.deals >= 3 || producer.ap >= 4000;
    if (!leader && !standout) continue;
    cards.push({ producer, award: leader ? (tied ? "Co-Top Producer" : "Top Producer") : "Above & Beyond",
      kind: "producer", standout, video: producer.deals >= 5 || producer.ap >= 8000 });
  }
  return cards;
}
