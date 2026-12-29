/**
 * The database finds a function by its name AND its argument names, and a miss
 * comes back as a quiet error. Both Command Center calls are checked here
 * against the migration that creates them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_command_centers.sql"));
const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
const hook = readFileSync("src/hooks/command-center/useCommandCenter.ts", "utf8");

it.each(["command_center_get", "command_center_answer"])("%s is called with the arguments it declares", (fn) => {
  const declared = [...(sql.match(new RegExp(`function public\\.${fn}\\(([^)]*)\\)\\s*returns`))?.[1] ?? "").matchAll(/(p_\w+) text/g)].map((m) => m[1]);
  const call = hook.match(new RegExp(`"${fn}",([^;]*);`))?.[1] ?? "";
  const passed = [...call.matchAll(/(p_\w+):/g)].map((m) => m[1]);
  expect(declared.length).toBeGreaterThan(0);
  expect(passed.sort()).toEqual(declared.sort());
});
