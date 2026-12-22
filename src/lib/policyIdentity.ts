// Ethos may supply only the last initial. Never use an initial alone to join clients.
export function samePolicyClient(record: string | null, first: string | null, last: string | null) {
  const clean = (s: string | null) => s?.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "") ?? "";
  const name = clean(record), given = clean(first), family = clean(last);
  if (!given || !family || !name) return false;
  return name === given + " " + family || (given.length > 1 && name === given + " " + family[0]);
}
