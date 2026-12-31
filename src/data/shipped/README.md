# Add a “What shipped” entry

Add **one JSON file** here per change. Leave the archive and banner alone. There is no number to bump.

Name it `YYYY-MM-DD-short-unique-slug.json` using the Phoenix date. Match the date and slug inside. For example, `2026-12-30-retry-call-notes.json` would contain

```json
{
  "ts": "2026-12-30",
  "label": "You can retry saving call notes when your signal returns.",
  "commit": "retry-call-notes"
}
```

Write one plain sentence about what someone can do. Leave out client information and em dashes. Add an optional `detail` string only when needed. Run `npm run check:metric-truth` and `npm run check:forbidden-language`, then stage the file with your change.
