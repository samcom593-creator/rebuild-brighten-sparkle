// Call scripts read like a call, not like a pasted doc (Sam, 2026-12-18: "The script itself is formatted wrongly
// ... more common than not. Make sure it's formatted in a way it's simple to utilize").
//
// The scripts in sales_scripts are pasted from Google Docs: vertical tabs where line breaks were, runs of 150
// spaces, lines of stray dots, headings typed in caps. This turns any body into sections, branches ("IF YES:"),
// stage directions ("( SOUND concerned )") and fill-ins ("Name:"), and fills the client's name in where the
// script says [Client Name]. The stored text is never changed.

export type ScriptBlock =
  | { kind: "heading"; text: string; note: string | null; id: string }
  | { kind: "cue"; text: string }
  | { kind: "branch"; label: string; text: string }
  | { kind: "direction"; text: string }
  | { kind: "field"; label: string; hint: string }
  | { kind: "line"; text: string }
  | { kind: "gap" };

export function normalizeScript(body: string | null | undefined): string {
  const lines = (body ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\v\f\u2028\u2029]/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    // a line of dots, commas or dashes is spacing left over from the doc
    .map((line) => (/^[\s.,·•_-]*$/.test(line) ? "" : line.replace(/^[.,]\s*/, "")));
  const out: string[] = [];
  for (const line of lines) {
    if (!line && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

const stripNotes = (s: string) => s.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
const letters = (s: string) => s.replace(/[^A-Za-z]/g, "");
const isCaps = (s: string) => {
  const l = letters(s);
  return l.length >= 3 && l.replace(/[^A-Z]/g, "").length / l.length >= 0.8;
};
const SMALL = new Set(["a", "an", "and", "of", "the", "to", "for", "in", "on", "or", "–", "-", "&"]);
const isTitle = (s: string) => {
  const words = s.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 8 && !/[?.!,;"]$/.test(s)
    && words.every((w) => SMALL.has(w.toLowerCase()) || /^[A-Z0-9#]/.test(w));
};
const slug = (s: string, n: number) => `script-${n}-${s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

export function parseScript(body: string | null | undefined): ScriptBlock[] {
  const lines = normalizeScript(body).split("\n");
  const blocks: ScriptBlock[] = [];
  let headings = 0;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) { blocks.push({ kind: "gap" }); return; }
    const prevBlank = i === 0 || !lines[i - 1].trim();
    // Only parentheses on the line: a stage direction for the agent. "(Beneficiary) (Get The Name)" is two notes;
    // "(55) a month that's a whole lot better RIGHT?" is a spoken line and stays one.
    if (/^\(/.test(line) && !line.replace(/\([^)]*\)?/g, "").trim()) {
      const notes = [...line.matchAll(/\(([^)]*)\)?/g)].map((m) => m[1].trim()).filter(Boolean);
      const inner = notes.join(" · ");
      // "(IF YES prospect Already Has Coverage)", "(If yes: Are you trying to quit?)": a branch written as a note.
      const asBranch = notes.length === 1 && inner.match(/^((?:IF|NO|YES)\b[^:]{0,90}?)(?::\s*(.*))?$/i);
      if (asBranch) blocks.push({ kind: "branch", label: asBranch[1].trim(), text: (asBranch[2] ?? "").trim() });
      else if (inner) blocks.push({ kind: "direction", text: inner });
      return;
    }
    // "IF YES: ...", "NO: ...", "< 2 YEARS (...):", "IF PRICE TOO HIGH: ..."
    const branch = line.match(/^((?:IF|NO|YES|OR|ELSE|OTHERWISE)\b[^:]{0,90}|[<>]\s*\d[^:]{0,90}):\s*(.*)$/i);
    if (branch) { blocks.push({ kind: "branch", label: branch[1].trim(), text: branch[2].trim() }); return; }
    // "GO HERE IF ANY PUSH BACK!!!! What life insurance? ..."
    const shout = line.match(/^([A-Z][A-Z '’]{8,}!+)\s*,?\s*(.*)$/);
    if (shout) { blocks.push({ kind: "branch", label: shout[1].replace(/!+$/, "").trim(), text: shout[2].trim() }); return; }
    const bare = stripNotes(line).replace(/[:\-–\s]+$/, "");
    const words = bare.split(/\s+/).filter(Boolean).length;
    const note = line.match(/\(([^)]*)\)/)?.[1]?.trim() || null;
    if (/^TRANSITION\b/.test(bare)) { blocks.push({ kind: "cue", text: line.replace(/[:\s]+$/, "") }); return; }
    // "DEEP DIVE:", "PITCHING PRICE", "START DATE- (Make as soon as possible)". A long caps line is an instruction.
    if (isCaps(bare) && words >= 2) {
      if (words <= 5) blocks.push({ kind: "heading", text: titleCase(bare), note, id: slug(bare, headings++) });
      else blocks.push({ kind: "cue", text: line });
      return;
    }
    // "Name:", "Phone #: Use Truepeoplesearch", "DOB:", "CVV:"
    const field = line.match(/^([A-Za-z][A-Za-z #/]{0,24}):\s*(.{0,40})$/);
    if (field && !/^(if|no|yes)\b/i.test(field[1])) { blocks.push({ kind: "field", label: field[1].trim(), hint: field[2].trim() }); return; }
    // "INTRO", "MEDICAL", "SOCIAL (stay slow and calm)"
    if (isCaps(bare) && letters(bare).length >= 4) {
      blocks.push({ kind: "heading", text: titleCase(bare), note, id: slug(bare, headings++) });
      return;
    }
    // "Needs Analysis", "Solidification", "Referral Generation – Build Your Book of Business"
    if (prevBlank && letters(bare).length >= 4 && bare.length <= 60 && isTitle(bare)) {
      blocks.push({ kind: "heading", text: bare, note, id: slug(bare, headings++) });
      return;
    }
    blocks.push({ kind: "line", text: line });
  });
  // no gap at the start or right after a heading
  return blocks.filter((b, i) => !(b.kind === "gap" && (i === 0 || blocks[i - 1].kind === "heading" || blocks[i - 1].kind === "gap")));
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|\s)([a-z])/g, (_m, sp: string, c: string) => sp + c.toUpperCase())
    .replace(/\b(Rx|Ssn|Dob|Fe)\b/g, (w) => w.toUpperCase());
}

export const scriptSections = (blocks: ScriptBlock[]) =>
  blocks.filter((b): b is Extract<ScriptBlock, { kind: "heading" }> => b.kind === "heading");

export type ScriptToken = { kind: "text" | "note" | "client" | "agent" | "slot"; text: string };

const CLIENT_SLOT = /^(?:client'?s? name|clients name|first_name|first name|name of client|prospect name)$/i;
const AGENT_SLOT = /^(?:agent name|agent_name|your name|agent'?s name)$/i;
/** Short fill-ins written in parentheses: "(state)", "(beneficiary)", "(price)". */
const FILL_SLOT = /^(?:state|name|full name|price|beneficiary|name beneficiary|carrier|address|policy amount|routing number|coverage amt|client|clients|carrier name)$/i;

/** Splits a line into plain text, stage notes "( ... )" and fill-ins "[Client Name]" / "{first_name}". */
export function tokenizeScriptLine(line: string, names: { client?: string | null; agent?: string | null } = {}): ScriptToken[] {
  const out: ScriptToken[] = [];
  const re = /(\[[^\]]+\]|\{[^}]+\}|\([^)]*\))/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index! > last) out.push({ kind: "text", text: line.slice(last, m.index) });
    const token = m[0];
    const inner = token.slice(1, -1).trim();
    if (CLIENT_SLOT.test(inner)) out.push(names.client ? { kind: "client", text: names.client } : { kind: "slot", text: inner });
    else if (AGENT_SLOT.test(inner)) out.push(names.agent ? { kind: "agent", text: names.agent } : { kind: "slot", text: inner });
    else if (token.startsWith("(") && !FILL_SLOT.test(inner)) out.push({ kind: "note", text: inner });
    else out.push({ kind: "slot", text: inner });
    last = m.index! + token.length;
  }
  if (last < line.length) out.push({ kind: "text", text: line.slice(last) });
  return out.filter((t) => t.text.trim() !== "" || t.kind === "text");
}
