export const drills = [
  { id: "price_cant_afford", label: "Price", pattern: /\b(can[’']?t afford|cannot afford|too expensive|outside my budget)\b/i },
  { id: "existing_coverage", label: "Existing coverage", pattern: /\b(already have (?:life )?insurance|already have (?:a )?policy|already covered)\b/i },
  { id: "spouse_decision", label: "Spouse decision", pattern: /\b(talk to|ask|check with) my (wife|husband|spouse|partner)\b/i },
  { id: "think_about_it", label: "Needs time", pattern: /\b(think (about it|it over)|sleep on it)\b/i },
  { id: "trust_scam", label: "Trust", pattern: /\b(is this (?:a scam|legit)|how do i know (?:this|you))\b/i },
];

interface Call {
  call_id: string;
  source: string;
  transcript: { text?: string; t?: string; s?: number }[] | null;
}

export function practiceTopics(calls: Call[]) {
  const reviewed = new Set<string>();
  const topics = drills.map(drill => ({ ...drill, count: 0, callId: "" }));
  for (const call of calls) {
    if (call.source !== "galaxy_dialer" || reviewed.has(call.call_id)) continue;
    const lines = call.transcript?.filter(line => line?.text?.trim());
    if (!lines?.length) continue;
    reviewed.add(call.call_id);
    for (const topic of topics) {
      if (!lines.some(line => topic.pattern.test(line.text!))) continue;
      topic.count++;
      if (!topic.callId) topic.callId = call.call_id;
    }
  }
  return { reviewed: reviewed.size, topics: topics.filter(t => t.count).sort((a, b) => b.count - a.count) };
}

export function drillPath(id: string) {
  return "/dashboard/call-lab?scenario=vet-fe-verification&focus=" + encodeURIComponent(id);
}
