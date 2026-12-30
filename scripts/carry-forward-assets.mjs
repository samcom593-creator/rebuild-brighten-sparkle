#!/usr/bin/env node
// carry-forward-assets.mjs — keep the previous builds' /assets files in the new deploy.
//
// Why: every client crash logged in the 7 days to 2026-12-25 (error_logs, 160+ rows) was the
// same event. A deploy replaced the content-hashed chunks, an open tab asked for a chunk
// name from the build it was running, the host answered 404, and the person saw a reload or
// the crash screen. chunkRecovery.ts repairs the tab afterwards; this stops the request
// from failing in the first place. The new deploy carries the files of the builds that were
// live in the last few days, so an old tab keeps working until its normal version check
// moves it to the new build.
//
// How: after `vite build`, read the live site's /asset-generations.json (the list this
// script wrote on the previous deploy) plus the files the live index.html boots from,
// download every /assets file the new build does not already have, and write the new list.
// Hashed names never collide: the same name is the same bytes.
//
// It never fails a build. Any network or parse problem logs one line and leaves dist as
// vite built it, which is today's behaviour.
//
// Usage:
//   node scripts/carry-forward-assets.mjs            # runs only on a Vercel production build
//   node scripts/carry-forward-assets.mjs --force    # run anywhere (local proof)
//   node scripts/carry-forward-assets.mjs --selftest # prove the planner both ways, no network
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIVE = (process.env.GALAXY_CARRY_FROM || "https://galaxyfinancial.org").replace(/\/$/, "");
const DIST = path.resolve(process.env.GALAXY_CARRY_DIST || path.join(project, "dist"));
const MANIFEST = "asset-generations.json";
const MAX_AGE_MS = 72 * 60 * 60 * 1000; // an open tab older than this takes the normal reload path
const MAX_CARRIED_BYTES = 150 * 1024 * 1024;
const MAX_FILE_BYTES = 6 * 1024 * 1024;
const TIME_BUDGET_MS = 90_000;
const CONCURRENCY = 16;
const SAFE_NAME = /^[A-Za-z0-9_.-]+\.(?:js|css|png|jpg|jpeg|webp|avif|svg|woff2?|json|map|wasm|mp3|ico)$/;
const REFERENCE = /(?:\.\/|\/assets\/|\bassets\/)([A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|png|jpe?g|webp|avif|svg|woff2?|mp3|wasm))(?![A-Za-z0-9_.-])/g;

/** File names a JS, CSS or HTML text refers to under /assets. */
export function referencedAssets(text) {
  const names = new Set();
  for (const match of text.matchAll(REFERENCE)) names.add(match[1]);
  return names;
}

/**
 * Decide which earlier generations stay.
 * generations: [{ id, builtAt, files: [{ name, bytes }] }] newest first.
 * Returns the kept generations with only the files the current build lacks.
 */
export function planCarry({ current, generations, now, maxAgeMs = MAX_AGE_MS, maxBytes = MAX_CARRIED_BYTES }) {
  const have = new Set(current);
  const kept = [];
  let bytes = 0;
  for (const generation of generations) {
    if (!generation || typeof generation.id !== "string" || !Array.isArray(generation.files)) continue;
    const builtAt = Number(generation.builtAt);
    if (!Number.isFinite(builtAt) || now - builtAt > maxAgeMs || builtAt > now + 60_000) continue;
    const files = [];
    let generationBytes = 0;
    for (const file of generation.files) {
      if (!file || typeof file.name !== "string" || !SAFE_NAME.test(file.name) || have.has(file.name)) continue;
      const size = Number(file.bytes) > 0 ? Number(file.bytes) : 0;
      if (size > MAX_FILE_BYTES) continue;
      files.push({ name: file.name, bytes: size });
      generationBytes += size;
    }
    // Whole generations only: half a build still crashes the tab that runs it.
    if (bytes + generationBytes > maxBytes) break;
    bytes += generationBytes;
    for (const file of files) have.add(file.name);
    kept.push({ id: generation.id, builtAt, files });
  }
  return { kept, bytes };
}

async function fetchText(url, signal) {
  const response = await fetch(url, { cache: "no-store", signal, headers: { "user-agent": "galaxy-carry-forward" } });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

async function pool(items, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) await worker(items[next++]);
  }));
}

async function listDist() {
  const names = await fs.readdir(path.join(DIST, "assets"));
  const files = [];
  for (const name of names) {
    const stat = await fs.stat(path.join(DIST, "assets", name));
    if (stat.isFile()) files.push({ name, bytes: stat.size });
  }
  return files;
}

async function run() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIME_BUDGET_MS);
  try {
    const current = await listDist();
    const currentNames = new Set(current.map((file) => file.name));
    const buildId = JSON.parse(await fs.readFile(path.join(DIST, "version.json"), "utf8")).id;

    // What the live site lists from its own earlier carries.
    let liveManifest = null;
    try {
      liveManifest = JSON.parse(await fetchText(`${LIVE}/${MANIFEST}`, controller.signal));
    } catch { // empty-catch-allow:carry-forward-first-run (no list yet: the crawl below still finds the live build)
    }
    const earlier = [];
    if (liveManifest?.current) earlier.push(liveManifest.current);
    if (Array.isArray(liveManifest?.carried)) earlier.push(...liveManifest.carried);

    // What the live site actually boots, found by reading it. This covers the first run and
    // a live build whose list is missing: the entry chunk names every lazy chunk it can load.
    let liveId = null;
    try {
      liveId = JSON.parse(await fetchText(`${LIVE}/version.json`, controller.signal)).id ?? null;
    } catch { // empty-catch-allow:carry-forward-live-id-optional (the crawl still runs under a fallback id)
    }
    if (liveId !== buildId && !earlier.some((generation) => generation.id === liveId)) {
      const seen = new Set();
      const queue = [...referencedAssets(await fetchText(`${LIVE}/`, controller.signal))];
      const crawled = [];
      while (queue.length) {
        const batch = queue.splice(0).filter((name) => !seen.has(name) && SAFE_NAME.test(name));
        for (const name of batch) seen.add(name);
        await pool(batch, async (name) => {
          crawled.push({ name, bytes: 0 });
          if (!/\.(?:js|css)$/.test(name) || currentNames.has(name)) return;
          try {
            for (const found of referencedAssets(await fetchText(`${LIVE}/assets/${name}`, controller.signal))) {
              if (!seen.has(found)) queue.push(found);
            }
          } catch { // empty-catch-allow:carry-forward-crawl-miss (a missing file is dropped at download time)
          }
        });
      }
      if (crawled.length) earlier.unshift({ id: liveId ?? "live", builtAt: Date.now() - 1000, files: crawled });
    }

    const { kept } = planCarry({ current: currentNames, generations: earlier, now: Date.now() });
    let downloaded = 0;
    let bytes = 0;
    let missed = 0;
    for (const generation of kept) {
      const landed = [];
      await pool(generation.files, async (file) => {
        try {
          const response = await fetch(`${LIVE}/assets/${file.name}`, { signal: controller.signal, headers: { "user-agent": "galaxy-carry-forward" } });
          const type = response.headers.get("content-type") ?? "";
          // The SPA fallback answers a missing path with index.html and status 200 on some hosts.
          if (!response.ok || type.includes("text/html")) { missed += 1; return; }
          const body = Buffer.from(await response.arrayBuffer());
          if (body.length === 0 || body.length > MAX_FILE_BYTES) { missed += 1; return; }
          await fs.writeFile(path.join(DIST, "assets", file.name), body, { flag: "wx" }).catch((error) => {
            if (error.code !== "EEXIST") throw error;
          });
          landed.push({ name: file.name, bytes: body.length });
          downloaded += 1;
          bytes += body.length;
        } catch {
          missed += 1; // empty-catch-allow:carry-forward-download-miss (counted and reported below)
        }
      });
      generation.files = landed;
    }
    const carried = kept.filter((generation) => generation.files.length > 0);
    await fs.writeFile(path.join(DIST, MANIFEST), JSON.stringify({
      current: { id: buildId, builtAt: Date.now(), files: current },
      carried,
    }));
    console.log(`[carry-forward-assets] kept ${downloaded} files (${(bytes / 1048576).toFixed(1)} MB) from ${carried.length} earlier build(s); ${missed} not found; ${Date.now() - started} ms`);
  } finally {
    clearTimeout(timer);
  }
}

function selftest() {
  const now = 1_800_000_000_000;
  const hour = 3_600_000;
  const refs = referencedAssets('import("./Home-AbC123.js");const m=["assets/Leads-x_9.js","assets/index-Q1.css"];fetch("/api/x.js");a{background:url(/assets/hero-9f.webp)}');
  const check = (name, ok) => { if (!ok) { console.error(`selftest FAILED: ${name}`); process.exit(1); } };
  check("finds relative and assets/ references", refs.has("Home-AbC123.js") && refs.has("Leads-x_9.js") && refs.has("index-Q1.css"));
  check("ignores non-asset paths", !refs.has("x.js"));
  check("finds images a stylesheet points at", refs.has("hero-9f.webp"));
  const generations = [
    { id: "b", builtAt: now - hour, files: [{ name: "a-1.js", bytes: 10 }, { name: "shared-1.js", bytes: 10 }] },
    { id: "c", builtAt: now - 2 * hour, files: [{ name: "a-0.js", bytes: 10 }, { name: "../../evil.js", bytes: 1 }] },
    { id: "old", builtAt: now - 100 * hour, files: [{ name: "ancient-1.js", bytes: 10 }] },
  ];
  const plan = planCarry({ current: new Set(["shared-1.js"]), generations, now });
  check("keeps recent builds", plan.kept.map((g) => g.id).join() === "b,c");
  check("skips files the new build already has", !plan.kept[0].files.some((f) => f.name === "shared-1.js"));
  check("refuses unsafe names", !plan.kept[1].files.some((f) => f.name.includes("..")));
  check("drops builds past the age limit", !plan.kept.some((g) => g.id === "old"));
  const tight = planCarry({ current: new Set(), generations, now, maxBytes: 25 });
  check("stops at the size limit on a whole build", tight.kept.map((g) => g.id).join() === "b");
  const future = planCarry({ current: new Set(), generations: [{ id: "f", builtAt: now + hour, files: [{ name: "f-1.js", bytes: 1 }] }], now });
  check("ignores a build stamped in the future", future.kept.length === 0);
  console.log("carry-forward-assets selftest: 9 of 9 passed");
}

if (process.argv.includes("--selftest")) {
  selftest();
} else if (process.env.VERCEL_ENV === "production" || process.argv.includes("--force")) {
  try {
    await run();
  } catch (error) {
    console.log(`[carry-forward-assets] skipped, the build is unchanged: ${String(error?.message ?? error).slice(0, 200)}`);
  }
} else {
  console.log("[carry-forward-assets] not a production build; nothing carried.");
}
