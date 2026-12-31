import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

// Preserve the AST positions used by retire-shipped-detail. No evaluation of
// contributor code, and no dependence on indentation or prose containing "ts:".
export function parseArchive(text) {
  const sf = ts.createSourceFile("shipped-data.ts", text, ts.ScriptTarget.Latest, true);
  if (sf.parseDiagnostics.length) throw new Error("shipped-data.ts does not parse");
  let arr;
  ts.forEachChild(sf, (n) => {
    if (ts.isVariableStatement(n))
      for (const d of n.declarationList.declarations)
        if (d.name.getText(sf) === "SHIPPED") arr = d.initializer;
  });
  if (!arr || !ts.isArrayLiteralExpression(arr) || !arr.elements.length)
    throw new Error("Expected a nonempty SHIPPED array");
  return arr.elements.map((e, i) => {
    if (!ts.isObjectLiteralExpression(e)) throw new Error(`entry ${i} is not an object literal`);
    const o = {};
    for (const p of e.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isStringLiteralLike(p.initializer))
        throw new Error(`entry ${i}: unexpected property ${p.getText(sf).slice(0, 80)}`);
      const key = p.name.getText(sf);
      if (!["ts", "label", "detail", "commit"].includes(key) || key in o)
        throw new Error(`entry ${i}: unknown or repeated field ${key}`);
      o[key] = { text: p.initializer.text, node: p, sf };
    }
    if (!o.ts?.text || !o.label?.text) throw new Error(`entry ${i}: missing ts or label`);
    return o;
  });
}

export function readShippedFiles(archivePath) {
  const dir = join(dirname(archivePath), "shipped");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.endsWith(".json")).map(name => {
    const path = join(dir, name);
    const source = readFileSync(path, "utf8");
    const item = JSON.parse(source);
    const match = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/.exec(name);
    if (!match || item?.ts !== match[1] || item.commit !== match[2]
      || !Number.isFinite(Date.parse(item.ts)) || new Date(item.ts).toISOString().slice(0, 10) !== item.ts
      || typeof item.label !== "string" || !item.label.trim()
      || ("detail" in item && typeof item.detail !== "string")
      || Object.keys(item).some(key => !["ts", "label", "commit", "detail"].includes(key)))
      throw new Error(`${name}: expected one dated entry matching its filename. See src/data/shipped/README.md`);
    return { path, source, item };
  });
}

// Only this number goes into the collapsed banner. The lazy module itself
// stays out of the dashboard dependency graph.
export function shippedTotal(root) {
  const file = join(root, "src/data/shipped-data.ts");
  return parseArchive(readFileSync(file, "utf8")).length + readShippedFiles(file).length;
}
