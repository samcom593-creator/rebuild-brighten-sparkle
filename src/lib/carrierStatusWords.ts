/**
 * Carrier feeds send statuses like SUBMITTED_FOR_FUTURE_ISSUANCE or NOT_TAKEN.
 * Agents read words: "Submitted for future issuance", "Not taken".
 */
export function carrierStatusWords(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  if (!/^[A-Z0-9_ -]+$/.test(text) || !/[_A-Z]{3,}/.test(text)) return text;
  const words = text.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
