/**
 * The approved call script laid out for reading on a live call (Sam 12-19: make the script easy to read and easy to
 * move around in, without changing a word of it).
 *
 * Layout only. Every word comes out in the order it went in; src/tests/lib/galaxyScriptBlocks.test.ts proves that on
 * every shape the script uses. The approved script itself is private and is never stored in this repository, so the
 * examples here and in the tests are made up. The only things removed are whitespace (runs of spaces, the vertical tabs
 * a document export leaves behind) and filler lines made of dots.
 *
 * Each line of the script becomes one block, so the agent can tell at a glance what to say out loud and what is a note:
 *   heading  the step's own title line
 *   say      words spoken to the customer (large)
 *   branch   "IF YES:", "NO:", "If No;" and similar: the condition as a tag, then what to say
 *   do       ALL-CAPS orders to the agent ("NOW MOVE TO THE NEXT PART")
 *   cue      a line that is only a direction in brackets ("(PAUSE HERE)"), or a note to the agent
 *   sub      a small heading inside a step ("PRICE SHEET", "Contact#1", "OR")
 *   fields   a fill-in form ("Name:", "DOB:", "Card #:")
 *   note     a short cheat-sheet line ("Small plan - 10k")
 * Inside any line, fill-ins such as [Client Name] or (Agent name) are marked, and short directions in brackets
 * ("( smile )") are set apart from the words around them.
 */

export type FillKey = "client" | "name" | "agent" | "state" | "address";
export type ScriptPiece = { kind: "text" | "fill" | "cue"; text: string; fill?: FillKey };
export type ScriptBlockKind = "heading" | "say" | "branch" | "do" | "cue" | "sub" | "fields" | "note";
export type ScriptField = { label: string; hint: string };
export type ScriptBlock = {
  /** The line it came from, counted in the step text. The text is fixed, so this is the block's identity. */
  id: string;
  kind: ScriptBlockKind;
  /** The condition on a branch ("IF YES"). */
  label?: string;
  pieces: ScriptPiece[];
  fields?: ScriptField[];
  /** A blank line came before it in the script. */
  gap: boolean;
  /** Where the line sends the agent: the start of a step title ("TRANSITION TO PRICING" sends them to PRICING). */
  jump?: string;
};

/** Words, as the "no word changed" promise counts them. */
export function scriptWords(text: string): string[] {
  return text.match(/[\p{L}\p{N}$#'’+]+/gu) ?? [];
}

/** Every word a block list puts on screen, in order. */
export function blockWords(blocks: ScriptBlock[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.label) out.push(...scriptWords(b.label));
    for (const p of b.pieces) out.push(...scriptWords(p.text));
    for (const f of b.fields ?? []) out.push(...scriptWords(f.label), ...scriptWords(f.hint));
  }
  return out;
}

const squash = (s: string) => s.replace(/[ \t  -​]+/g, " ").trim();

/** Which fill-in a bracket names, when the call screen holds a value for it. */
export function fillKey(inner: string): FillKey | undefined {
  const s = squash(inner).toLowerCase();
  if (/^clients? name$|^client$/.test(s)) return "client";
  if (/^(say )?(full )?name$/.test(s)) return "name";
  if (/^(agent|your) name$/.test(s)) return "agent";
  if (s === "state") return "state";
  if (s === "address") return "address";
  return undefined;
}

const VALUE_WORDS = /(name|client|agent|state|address|beneficiary|price|carrier|number|amount|tell you|they said|calling)\b/i;
const NOT_A_VALUE = /\b(and|or|if|go|get|wait|make|write|confirm|reconfirm|sound|loop|answers|repeat|build|give|click|explain)\b/i;

/** One bracketed part of a line: a fill-in the agent says out loud, or a direction to them. */
function bracketPiece(raw: string): ScriptPiece {
  const inner = squash(raw.slice(1, -1));
  const fill = fillKey(inner);
  if (raw.startsWith("[") || fill) return { kind: "fill", text: raw, fill };
  const words = inner.split(" ").filter(Boolean).length;
  const value = /^\$|^[\d,.]+$|^resay\b/i.test(inner) || (words <= 5 && VALUE_WORDS.test(inner) && !NOT_A_VALUE.test(inner));
  return { kind: value ? "fill" : "cue", text: raw };
}

/** A line cut into plain words, fill-ins and bracketed directions. */
export function scriptPieces(line: string): ScriptPiece[] {
  const out: ScriptPiece[] = [];
  let last = 0;
  for (const m of line.matchAll(/\[[^\]]+\]|\([^()]*\)/g)) {
    const at = m.index ?? 0;
    // "Name(s)": a bracket stuck to the word before it is part of that word.
    if (at > 0 && /[\p{L}\p{N}]/u.test(line[at - 1])) continue;
    if (at > last) out.push({ kind: "text", text: line.slice(last, at) });
    out.push(bracketPiece(m[0]));
    last = at + m[0].length;
  }
  if (last < line.length) out.push({ kind: "text", text: line.slice(last) });
  // Trim the outer edges only; the spaces between pieces stay so words never run together.
  if (out.length) {
    out[0] = { ...out[0], text: out[0].text.replace(/^\s+/, "") };
    const end = out.length - 1;
    out[end] = { ...out[end], text: out[end].text.replace(/\s+$/, "") };
  }
  return out.filter((p) => p.text.length > 0);
}

const FIELD = /^(Name|Relationship|Phone #|Phone|DOB|Email|Card #|Expiration|CVV|Routing #|Account #):\s*(.*)$/;
const BRANCH = /^((?:IF|If)\b[^:;]{0,70}?|NO|No|YES|Yes)\s*[:;]\s*(.*)$/;
/** ",Who is this? : I am ..." (what the customer says, then the answer). */
const ASKED = /^,?\s*([^:?]{2,40}\?)\s*:\s*(.+)$/;
const ACTION_VERBS = /^(TRANSITION|CALL|NOW|NEXT|GO|WRITE|BUILD|GOOGLE|CLICK)\b/;
/** Mixed-case lines that start like an instruction are notes to the agent, never said out loud. */
const AGENT_NOTE = /^(Begin to|Figure out|Pick (the )?correct|Click)\b/;
const CHEAT_LINE = /^[A-Za-z][A-Za-z ]{2,30}?\s+-?\s*\d+(?:\s*(?:to|-)\s*\d+)?k$/i;
/** A spoken line that stops on one of these was only broken to fit the page; the next line finishes the sentence. */
const DANGLING = /\b(so|all|about|like|the|a|an|to|of|and|or|for|with|your|at|in|on)$/i;

const outsideBrackets = (s: string) => s.replace(/\[[^\]]*\]|\([^()]*\)/g, " ");
const isAllCaps = (s: string) => {
  const t = outsideBrackets(s);
  return !/[a-z]/.test(t) && (t.match(/[A-Z]/g) ?? []).length >= 2;
};
const onlyBrackets = (s: string) => s.startsWith("(") && outsideBrackets(s).trim() === "";

/** Where a line sends the agent, as the start of a step title, or null. */
export function scriptJumpTarget(text: string, kind: ScriptBlockKind): string | null {
  const t = squash(text);
  const to = /TRANSITION TO ([A-Z][A-Z ]*?)(?: TO\b|[.!]|$)/.exec(t);
  if (to) return to[1].trim();
  const back = /\bgo back to ([a-z ]+?)\)?$/i.exec(t);
  if (back) return back[1].trim();
  // A branch whose whole answer is a step's name ("IF OVER 50: PLAN B PITCH").
  if (kind === "branch" && t.length >= 4 && !/[a-z]/.test(t)) return t;
  return null;
}

/** The step a jump lands on: the first step whose title starts with the target, ignoring case. */
export function jumpStepIndex(target: string | undefined, titles: string[]): number {
  if (!target) return -1;
  const want = target.toLowerCase();
  return titles.findIndex((t) => squash(t).toLowerCase().startsWith(want));
}

function classify(line: string): Omit<ScriptBlock, "gap" | "id"> {
  const field = FIELD.exec(line);
  if (field) return { kind: "fields", pieces: [], fields: [{ label: field[1], hint: field[2] }] };
  if (onlyBrackets(line)) {
    const single = /^\(([^()]*)\)$/.exec(line);
    const inner = single ? squash(single[1]) : null;
    const b = inner ? BRANCH.exec(inner) : null;
    if (b && b[2]) return { kind: "branch", label: squash(b[1]), pieces: scriptPieces(b[2]) };
    // A whole line of capitals in brackets is an order, not an aside.
    if (inner && !/[a-z]/.test(inner) && inner.split(/\s+/).length >= 5) return { kind: "do", pieces: scriptPieces(line) };
    return { kind: "cue", pieces: scriptPieces(line) };
  }
  if (/^\([^)]*$/.test(line)) return { kind: "cue", pieces: scriptPieces(line) };
  const b = BRANCH.exec(line);
  if (b) return { kind: "branch", label: squash(b[1]), pieces: scriptPieces(b[2]) };
  const asked = ASKED.exec(line);
  if (asked) return { kind: "branch", label: squash(asked[1]), pieces: scriptPieces(asked[2]) };
  if (/^[A-Za-z]+#\d+$/.test(line) || line === "OR") return { kind: "sub", pieces: scriptPieces(line) };
  if (line.endsWith(":") && line.length <= 90 && /^[A-Z]/.test(line)) return { kind: "sub", pieces: scriptPieces(line) };
  if (isAllCaps(line)) {
    const words = outsideBrackets(line).trim().split(/\s+/).filter(Boolean);
    return { kind: words.length <= 3 && !ACTION_VERBS.test(line) ? "sub" : "do", pieces: scriptPieces(line) };
  }
  if (AGENT_NOTE.test(line)) return { kind: "cue", pieces: scriptPieces(line) };
  if (CHEAT_LINE.test(line)) return { kind: "note", pieces: scriptPieces(line) };
  return { kind: "say", pieces: scriptPieces(line) };
}

const plain = (b: ScriptBlock) => b.pieces.map((p) => p.text).join("");

/**
 * One step of the script (or one objection card) as blocks. `title` is the step's heading as approvedScriptSteps() cut
 * it; the first line matching it becomes the heading block.
 */
export function scriptBlocks(text: string, title?: string): ScriptBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\u000b/g, "\n").split("\n")
    // A long run of spaces in an export stands for a new column, so it starts a new line.
    .flatMap((l) => l.split(/ {6,}|\t{2,}/));
  const head = title ? squash(title) : null;
  const out: ScriptBlock[] = [];
  let gap = false;
  let headingDone = !head;
  for (const [n, raw] of lines.entries()) {
    const line = squash(raw);
    if (!line || /^[.\s]+$/.test(line)) { if (out.length) gap = true; continue; }
    if (!headingDone && line === head) {
      out.push({ id: `l${n}`, kind: "heading", pieces: scriptPieces(line), gap: false });
      headingDone = true;
      gap = false;
      continue;
    }
    headingDone = true;
    const block: ScriptBlock = { id: `l${n}`, ...classify(line), gap };
    gap = false;
    const prev = out[out.length - 1];
    if (block.kind === "say" && prev?.kind === "say" && DANGLING.test(plain(prev))) {
      prev.pieces = [...prev.pieces, { kind: "text", text: " " }, ...block.pieces];
      continue;
    }
    if (block.kind === "fields" && prev?.kind === "fields" && !block.gap) {
      prev.fields = [...(prev.fields ?? []), ...(block.fields ?? [])];
      continue;
    }
    const jump = scriptJumpTarget(plain(block), block.kind);
    if (jump) block.jump = jump;
    out.push(block);
  }
  return out;
}
