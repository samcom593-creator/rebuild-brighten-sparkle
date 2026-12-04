// Entry point for the Studio's existing production-posters launch agent.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./production-posters.mjs", import.meta.url));
const root = path.join(process.env.HOME, "business-ops", "production-posters");
const clock = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const parts = Object.fromEntries(clock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
const yesterday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - 1)).toISOString().slice(0, 10);

async function receipt(filename) {
  try { return JSON.parse(await readFile(filename, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function run(...args) {
  execFileSync(process.execPath, [worker, ...args], { stdio: "inherit", timeout: 900_000 });
}
async function closeYesterday() {
  if (parts.hour === "00" && Number(parts.minute) < 20) return;
  const dir = path.join(root, yesterday);
  const marker = path.join(dir, "gallery-final.json");
  if ((await receipt(marker))?.day === yesterday) return;
  const sent = await receipt(path.join(dir, "delivery.json"));
  // If Discord already delivered, a retry only needs the gallery.
  run(sent?.day === yesterday && /^\d{16,22}$/.test(String(sent.message_id)) ? "--gallery-only" : "--publish");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(marker + ".tmp", JSON.stringify({ day: yesterday, finishedAt: new Date().toISOString() }) + "\n", { mode: 0o600 });
  await rename(marker + ".tmp", marker);
}

if (process.argv.length !== 3 || process.argv[2] !== "--scheduled") throw new Error("Expected --scheduled");
try { await closeYesterday(); }
catch (error) {
  console.error("Completed-day awards will retry at the next interval.", error.message);
  process.exitCode = 1;
}
try { run("--live-gallery"); }
catch (error) { console.error("Live awards will retry.", error.message); process.exitCode = 1; }
try { run("--live-gallery", "--period=weekly"); }
catch (error) { console.error("Weekly awards will retry.", error.message); process.exitCode = 1; }
const appreciation = fileURLToPath(new URL("./award_appreciation.py", import.meta.url));
try { execFileSync("/opt/homebrew/bin/python3", [appreciation, "--scheduled"], { stdio: "inherit", timeout: 1_800_000 }); }
catch (error) { console.error("Producer appreciation will retry.", error.message); process.exitCode = 1; }
