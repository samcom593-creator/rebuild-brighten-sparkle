export const drills = [
  { id: "price_cant_afford", label: "Price", action: "Ask what monthly amount would feel comfortable, then pause for the answer.", pattern: /\b(can[’']?t afford|cannot afford|too expensive|outside my budget)\b/i },
  { id: "existing_coverage", label: "Existing coverage", action: "Ask what their current policy covers and whether there is a gap they want to review.", pattern: /\b(already have (?:life )?insurance|already have (?:a )?policy|already covered)\b/i },
  { id: "spouse_decision", label: "Spouse decision", action: "Ask whether they would like to schedule a conversation with their partner.", pattern: /\b(talk to|ask|check with) my (wife|husband|spouse|partner)\b/i },
  { id: "think_about_it", label: "Needs time", action: "Ask which detail they would like to think through before deciding.", pattern: /\b(think (about it|it over)|sleep on it)\b/i },
  { id: "trust_scam", label: "Trust", action: "Offer a way to verify your identity and ask whether they want to continue.", pattern: /\b(is this (?:a scam|legit)|how do i know (?:this|you))\b/i },
];

interface Call {
  call_id: string;
  source: string;
  disposition?: string | null;
  transcript: { text?: string; t?: string; s?: number }[] | null;
}

export function practiceTopics(calls: Call[]) {
  const reviewed = new Set<string>();
  const topics = drills.map(drill => ({ ...drill, count: 0, declined: 0, callId: "", phrase: "", stamp: "" }));
  for (const call of calls) {
    if (call.source !== "galaxy_dialer" || reviewed.has(call.call_id)) continue;
    const lines = call.transcript?.filter(line => line?.text?.trim());
    if (!lines?.length) continue;
    reviewed.add(call.call_id);
    for (const topic of topics) {
      const line = lines.find(line => topic.pattern.test(line.text!));
      if (!line) continue;
      const declined = /^(ni|not interested)$/i.test(call.disposition?.trim() ?? "");
      if (declined) topic.declined++;
      topic.count++;
      if (!topic.callId || (declined && topic.declined === 1)) {
        topic.callId = call.call_id;
        topic.phrase = line.text!.trim();
        topic.stamp = line.t || (typeof line.s === "number" && line.s >= 0 ? String(Math.floor(line.s)) : "");
      }
    }
  }
  return { reviewed: reviewed.size, topics: topics.filter(t => t.count).sort((a, b) => b.declined - a.declined || b.count - a.count) };
}

export function drillPath(id: string) {
  return "/dashboard/call-lab?scenario=vet-fe-verification&focus=" + encodeURIComponent(id);
}
