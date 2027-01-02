import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The database half of "owner only". The behavioural proof is scripts/tests/run-gallery-owner-only.py.
describe("sam_gallery_files is owner only", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230103000_sam_gallery_files.sql"), "utf8").replace(/--.*$/gm, "");
  it("has row security on, one read policy gated on is_sam(), and no write or visitor grant", () => {
    expect(sql).toContain("alter table public.sam_gallery_files enable row level security");
    expect(sql.match(/create policy/g)).toHaveLength(1);
    expect(sql).toMatch(/for select to authenticated using \(\(select public\.is_sam\(\)\)\)/);
    expect(sql).toContain("revoke all on public.sam_gallery_files from public, anon, authenticated");
    expect(sql.match(/grant [^;]* to authenticated/g)).toEqual(["grant select on public.sam_gallery_files to authenticated"]);
    expect(sql).not.toMatch(/grant [^;]* to [^;]*anon/);
    expect(sql).toContain("('private_table', 'sam_gallery_files',");
  });
});
