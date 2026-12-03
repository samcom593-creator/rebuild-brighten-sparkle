// Default channel flows forward inbound messages for triage. Only recruiting signals
// are retained, and forwarding alone never books a meeting or sends a prospect reply.
export function privateHandoffIntent(text: string, priorRecruiting: boolean) {
  const normalized = text.toLowerCase().replace(/[’‘]/g, "'");
  if (/\b(stop|unsubscribe|not interested|leave me alone)\b/.test(normalized)) return null;
  const unlicensed = /\b(unlicensed|not (?:yet )?licensed|no (?:life insurance )?licen[cs]e|(?:don't|do not) have (?:a |my )?(?:life insurance )?licen[cs]e)\b/.test(normalized);
  const licensed = !unlicensed && /\b(?:(?:i'm|im|i am|already|currently|newly|just got) licensed|(?:i (?:have|hold|got)|got my) (?:my |a )?(?:life(?: and health| insurance)? |insurance )?licen[cs]e|licensed (?:life|insurance|agent|producer)|i (?:write|sell) (?:final expense|life insurance))\b/.test(normalized);
  if (licensed) return "licensed";
  const joining = /\b(?:join (?:your|the) (?:team|agency)|join galaxy|(?:work|contract|get contracted) (?:with|for|under) (?:you|sam|galaxy)|interested in (?:joining|contracting)|how (?:do|can) i (?:apply|join)|(?:selling|sell|write|writing) (?:final expense|life insurance)|fe mostly)\b/.test(normalized);
  const callback = /\b(?:can|please|feel free to) (?:call|text) (?:me|tomorrow|today)|\bcall me (?:today|tomorrow|about (?:joining|contracting))/.test(normalized);
  const phone = /(?:\+?1[ .-]?)?\(?[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4}\b/.test(normalized);
  const affirmative = /^(?:yes(?: i (?:do|am))?|i do|yep|yeah)[.! ]*$/.test(normalized.trim());
  if (joining || (callback && phone) || (priorRecruiting && (phone || callback || affirmative))) return "opportunity";
  return null;
}
