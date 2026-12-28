// vercel.json sends /assets/* requests here only when no such file exists. The /assets header rule
// marks every answer "immutable" for a year, 404s included, so a file asked for in the middle of a
// release stayed missing in that browser on every reload (the 2026-12-23 crash screens). A header
// set by a function wins over vercel.json, so this 404 is never stored.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function handler(_req: any, res: any) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  return res.status(404).send("Not found");
}
