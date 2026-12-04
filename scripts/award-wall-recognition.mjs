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

    cards.push({ producer, award: leader ? (tied ? "Co-Top Producer" : "Top Producer") : standout ? "Above & Beyond" : "Daily Achievement",
      kind: "producer", standout, video: producer.deals >= 5 || producer.ap >= 8000 });
  }
  return cards;
}

export function weeklyTeamAwards(posted, bonus, hires) {
  const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const awards = [];
  if (posted > 0) {
    const total = (Math.round(posted * 100) + bonus * 100) / 100;
    awards.push({
      file: "weekly-team-production.png",
      title: total >= 100_000 ? "$100,000 Weekly Team Award" : "Weekly Team Production",
      value: dollars.format(total), caption: "Team award total",
      summary: dollars.format(posted) + " posted annual premium + " + dollars.format(bonus) + " team bonus",
    });
    if (posted >= 100_000) awards.push({
      file: "weekly-posted-milestone.png", title: "$100,000 Posted in One Week", value: dollars.format(posted),
      caption: "Posted annual premium", summary: "Galaxy Financial cleared $100,000 in posted annual premium this week.",
    });
  }
  if (hires.total >= 16) awards.push({
    file: "weekly-hiring-milestone.png", title: "16 Hires in One Week", value: String(hires.total),
    caption: "Verified hires", summary: hires.total + " verified hires · " + hires.licensed + " licensed",
  });
  return awards;
}

export function weekEnding(day) {
  const sunday = new Date(day + "T12:00:00Z");
  sunday.setUTCDate(sunday.getUTCDate() + (7 - sunday.getUTCDay()) % 7);
  return sunday.toISOString().slice(0, 10);
}
