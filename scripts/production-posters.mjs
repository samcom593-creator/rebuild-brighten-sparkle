// Scheduled team production graphics. A missing local flag defaults to preview only.
import { assertAwardPresentation, producerAwards, weeklyTeamAwards, weekEnding } from "./award-wall-recognition.mjs";
import { renderProducerHighlight } from "./producer-highlight.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const repo = process.env.GALAXY_POSTER_REPO ?? fileURLToPath(new URL("../", import.meta.url));
const { chromium } = createRequire(path.join(repo, "package.json"))("playwright");
const home = process.env.HOME;
const credentials = path.join(home, ".config", "apex-creds");
const tz = "America/Phoenix";
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
const today = dayKey.format(new Date());
const priorDay = new Date(`${today}T12:00:00-07:00`);
priorDay.setUTCDate(priorDay.getUTCDate() - 1);
const previewToday = process.argv.includes("--preview-today");
if (previewToday && process.argv.length !== 3) throw new Error("Preview the current day without delivery flags");
const live = previewToday || process.argv.includes("--live-gallery");
const archiveDay = process.argv.find(arg => arg.startsWith("--gallery-day="))?.slice("--gallery-day=".length);
if (archiveDay !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(archiveDay) || archiveDay >= today ||
  !process.argv.includes("--gallery-only") || process.argv.some(arg => ["--live-gallery","--publish","--preflight","--sample"].includes(arg)))) {
  throw new Error("A dated backfill requires a completed day and gallery-only mode");
}

const publish = process.argv.includes("--publish");
const sample = process.argv.includes("--sample");
const preflight = process.argv.includes("--preflight");
const galleryOnly = process.argv.includes("--live-gallery") || process.argv.includes("--gallery-only");
if (live && (publish || preflight)) throw new Error("Live gallery updates cannot deliver to Discord");
if (sample && (publish || preflight || galleryOnly)) throw new Error("A sample cannot use the publishing connection");
const period = process.argv.find(arg => arg.startsWith("--period="))?.slice(9) ?? "daily";
const archiveChannelArt = process.argv.includes("--channel-art");
if (archiveChannelArt && (!archiveDay || !galleryOnly || period !== "daily")) throw new Error("Channel artwork requires a dated daily gallery reprint");
const liveWeek = period === "weekly" && process.argv.includes("--live-gallery");
if (!["daily","weekly","monthly"].includes(period) || (period !== "daily" && !liveWeek && (!archiveDay || !galleryOnly))) throw new Error("Expected a completed award period");
const day = liveWeek ? weekEnding(today) : archiveDay ?? (live ? today : dayKey.format(priorDay));
const through = liveWeek ? today : day;
const end = new Date(day + "T12:00:00Z");
const start = new Date(end);
const next = new Date(end);
next.setUTCDate(next.getUTCDate() + 1);
if (period === "weekly") {
  if (end.getUTCDay() !== 0) throw new Error("The award week ends on Sunday");
  start.setUTCDate(start.getUTCDate() - 6);
}
if (period === "monthly") {
  if (next.getUTCDate() !== 1) throw new Error("Expected the last day of the month");
  start.setUTCDate(1);
}
const startDay = start.toISOString().slice(0, 10);
const album = period === "daily" ? "editions" : period;
const artPrefix = period === "daily" ? `artwork/${day}` : `artwork/${period}/${day}`;
const output = process.env.GALAXY_POSTER_DIR ?? path.join(home, "business-ops", "production-posters", ...(period === "daily" ? [] : [period]), day, ...(liveWeek ? ["in-progress"] : []));
const fixture = {
  day, headline: "One Day Production", total_ap: 31548, team_deals: 18, agent_count: 8, hires: { total: 30, licensed: 10 },
  producers: [10367, 8602, 4765, 3244, 2115, 1320, 1135].map((ap, index) => ({
    id: String(index), name: `Sample Producer ${String.fromCharCode(65 + index)}`, ap, deals: 7 - index, photo_url: null, first_month: index === 0 || index === 3,
  })),
};

async function databaseQuery(sql) {
  const file = process.env.GALAXY_DB_POOLER_FILE ?? path.join(home, "projects", "rebuild-brighten-sparkle", "supabase", ".temp", "pooler-url");
  const pooler = (await readFile(file, "utf8")).trim();
  const psql = process.env.GALAXY_PSQL ?? "/opt/homebrew/opt/libpq/bin/psql";
  const password = (await readFile(path.join(credentials, "supabase-db-password.token"), "utf8")).trim();
  return execFileSync(psql, ["-XAtq", pooler, "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8", timeout: 15_000, env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: "5", PGOPTIONS: "-c statement_timeout=9000" },
  }).trim();
}

const escapeHTML = (value) => String(value).replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
const exactDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const ordinal = index => String(index + 1).padStart(2, "0");
const asset = async (name, type) => `data:${type};base64,${(await readFile(path.join(repo, "public", name))).toString("base64")}`;
const baseUrl = sample ? null : new URL((await readFile(path.join(credentials, "supabase.url"), "utf8")).trim()).origin;

async function sitePhoto(value) {
  if (typeof value !== "string" || !value || !baseUrl) return null;
  const url = /^https:\/\//.test(value) ? new URL(value) : new URL(`/storage/v1/object/public/avatars/${value.split("/").map(encodeURIComponent).join("/")}`, baseUrl);
  if (url.origin !== baseUrl || !url.pathname.startsWith("/storage/v1/object/public/avatars/")) return null;
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3500) });
    const type = response.headers.get("content-type")?.split(";")[0] ?? "";
    if (!response.ok || !["image/png", "image/jpeg", "image/webp"].includes(type)) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 6_000_000) return null;
    return `data:${type};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

async function profilePhoto(producer) {
  const existing = await sitePhoto(producer.photo_url);
  if (existing || !/^[a-f0-9-]{36}$/.test(producer.id)) return existing;
  const file = path.join(home, "business-ops", "production-posters", "approved-portraits", producer.id + ".jpg");
  try {
    const bytes = await readFile(file);
    if (bytes.length > 6_000_000 || bytes[0] !== 255 || bytes[1] !== 216) throw new Error("Invalid approved award portrait");
    return `data:image/jpeg;base64,${bytes.toString("base64")}`;
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

const graphics = async () => ({
  logo: await asset("img/galaxy-financial-logo.webp", "image/webp"),
  artwork: await asset("img/galaxy-award-engraving.webp", "image/webp"),
  emblem: await asset("pwa-192x192.png", "image/png"),
  font: await asset("fonts/hanken-grotesk.woff2", "font/woff2"),
});

function poster({ report, producer, photo, art, growth, channelScore, award, opener, teamAward, milestone }) {
  const dateLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(report.day));
  const weekDates = new Intl.DateTimeFormat("en-US", { dateStyle:"medium", timeZone:"UTC" });
  const stamp = liveWeek ? weekDates.formatRange(start, new Date(through + "T12:00:00Z")) + " · Week to date" : live ? dateLabel + " · Day in progress" : period === "weekly"
    ? weekDates.formatRange(start,end)
    : period === "monthly" ? new Intl.DateTimeFormat("en-US", { month:"long",year:"numeric", timeZone:"UTC" }).format(end) : dateLabel;
  const star = '<span class="first-month-star">★</span>';
  const hasFirstMonth = report.producers.some(person => person.first_month);
  const results = report.producers.map((p, i) => `<li><b>${ordinal(i)}</b><span>${escapeHTML(p.name)}${p.first_month ? " " + star : ""}</span><strong>${exactDollars.format(p.ap)} AP<small>${p.deals} ${p.deals === 1 ? "deal" : "deals"}</small></strong></li>`).join("");
  const licensed = Number(report.hires?.licensed ?? 0);
  const hires = Number(report.hires?.total ?? 0);
  const hireCopy = `<h1>AGENCY GROWTH</h1><div class="growth-emblem"><img src="${art.emblem}" alt=""></div>
    <p class="amount">${hires}</p><h2 class="ribbon">${hires === licensed ? "LICENSED HIRES IN ONE DAY" : "HIRES IN ONE DAY"}</h2>
    <p class="growth-sub">${hires === licensed ? "Verified across the agency" : `${licensed} licensed hires in one day`}</p>`;
  const copy = milestone ? `<h1>${escapeHTML(milestone.title)}</h1><div class="growth-emblem"><img src="${art.emblem}" alt=""></div>
    <p class="amount">${escapeHTML(milestone.value)}</p><h2 class="ribbon">${escapeHTML(milestone.caption)}</h2>
    ${milestone.detail ? `<p class="growth-sub">${escapeHTML(milestone.detail)}</p>` : ""}` : growth ? hireCopy : producer ? `
    <h1>${escapeHTML(award)}</h1>
    <div class="photo ${photo ? "photo-live" : ""}"><img alt="" src="${photo || art.emblem}"></div>
    <h2>${escapeHTML(producer.name)}</h2>${producer.first_month ? '<p class="first-month-label">★ FIRST MONTH</p>' : ""}<p class="amount">${exactDollars.format(opener ? opener.ap : producer.ap)}</p>
    <p class="ribbon">${opener ? "FIRST POSTED ANNUAL PREMIUM" : producer.deals + " POSTED " + (producer.deals === 1 ? "DEAL" : "DEALS") + " · ANNUAL PREMIUM"}</p>` :
    `<p class="amount">${channelScore ? report.team_deals : exactDollars.format(teamAward)}</p><canvas id="production-headline" width="960" height="88" aria-label="${escapeHTML(channelScore ? "Team deals" : report.headline)}"></canvas>
    ${channelScore ? `<p class="team-deals">Team production · ${exactDollars.format(teamAward)} recognition total</p>` : Number.isSafeInteger(report.team_deals) ? `<p class="team-deals">Recognition total · ${report.team_deals} team deals</p>` : ""}
    <h2 class="featured">FEATURED PRODUCERS</h2><ol>${results}</ol><p class="caption">${[hasFirstMonth && star + " FIRST MONTH", channelScore?.count].filter(Boolean).join(" · ")}</p>`;
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><style>
    @font-face{font-family:"Hanken Grotesk";src:url("${art.font}");font-weight:100 900}
    *{box-sizing:border-box}
    body{margin:0;background:#12080c;color:#fff3db;font-family:"Hanken Grotesk",sans-serif}
    main{position:relative;isolation:isolate;height:1030px;width:824px;overflow:hidden;padding:39px 50px 67px;text-align:center;display:flex;flex-direction:column;align-items:stretch;background:#210408 url("${art.artwork}") center / cover}
    .logo{width:280px;height:80px;object-fit:contain;margin:0 auto 15px;display:block;filter:drop-shadow(0 3px 4px black)}
    h1,h2,p,ol{margin:0}
    h1,h2,.amount,li{font-family:Impact,"Hanken Grotesk",sans-serif;font-weight:900}
    h1,h2,.amount{font-style:normal;text-transform:uppercase;line-height:1.02}
    .amount,.single h1,.growth h1,.single h2,.featured{color:transparent;background:linear-gradient(174deg,#fffbea 15%,#bdaa90 37%,#fff9df 49%,#e7d1ac 72%,#b2a18b 94%);background-clip:text;transform:skew(-9deg);filter:drop-shadow(1px 3px 0 #33120c) drop-shadow(0 5px 4px #040102)}
    h1{font-size:90px}.amount{font-size:168px;letter-spacing:-.028em;white-space:nowrap}
    .ribbon{font-size:47px;line-height:1.16;margin:5px auto 0;width:fit-content;max-width:100%;padding:4px 28px 6px;transform:skew(-12deg);background:linear-gradient(90deg,#370007,#a8141c 20%,#5c070e 80%,#250306);border-block:2px solid #f25545;box-shadow:0 5px 6px #0a0001;text-shadow:0 3px 0 #290307}
    #production-headline{width:100%;height:auto;margin:5px auto 0;display:block}
    .first-month-star,.first-month-label{color:#ffe094;text-shadow:0 2px 3px #26060a}
    .first-month-label{font-size:24px;font-weight:800;letter-spacing:.12em}
    .featured{margin:30px 0 10px;font-size:51px}
    ol{list-style:none;padding:5px 16px;border:2px solid #8a2820;border-radius:4px;background:linear-gradient(100deg,#100908eb,#160b0bd9);box-shadow:0 9px 15px #0e0004}
    li{min-height:56px;display:grid;grid-template-columns:52px minmax(0,1fr) 255px;align-items:center;gap:9px;padding:5px 7px;text-align:left;border-bottom:1px solid #972425;font-size:31px;line-height:1.03}
    li:last-child{border:0}li b{color:#dcc7a4}li span{overflow-wrap:anywhere}li strong{text-align:right;white-space:nowrap;font-size:28px}li small{display:block;font-size:19px;color:#ead8c4}.team-deals{margin:6px 0;font-size:26px;font-weight:800}.single .amount{font-size:130px}
    .caption,.date{font-size:18px;letter-spacing:.10em;font-weight:850;text-transform:uppercase;text-shadow:0 2px 5px #000}
    .caption{margin-top:14px}.date{position:absolute;bottom:31px;left:40px;right:40px;color:#f2dec8}
    .photo,.growth-emblem{flex:1;min-height:0;display:grid;place-items:center;margin:10px 0}
    .photo img,.growth-emblem img{width:200px;height:200px;object-fit:contain;border-radius:22%;box-shadow:0 12px 45px #0c0102}
    .photo-live img{width:100%;height:100%;min-height:0;object-fit:contain;border-radius:0;box-shadow:none;mask-image:linear-gradient(#000 84%,transparent)}
    .single h2{font-size:66px;padding:4px 5px;overflow-wrap:anywhere}.single .amount{font-size:139px}
    .single .ribbon{font:italic 850 28px/1.2 "Hanken Grotesk",sans-serif}
    .growth .amount{font-size:185px}.growth .ribbon{font-size:49px}
    .weekly-milestone h1{font-size:68px}.weekly-milestone .amount{font-size:100px}.weekly-milestone .growth-sub{font-size:26px}
    .growth-sub{margin:17px 0 10px;font-size:32px;font-style:italic;font-weight:850;text-transform:uppercase}
  </style><main class="${milestone ? "growth weekly-milestone" : growth ? "growth" : producer ? "single" : "team"}"><img class="logo" src="${art.logo}" alt="Galaxy Financial">${copy}<p class="date">${escapeHTML(stamp)}</p></main></html>`;
}

async function requestDelivery(posters) {
  const serviceToken = await databaseQuery("select value from public.system_settings where key = 'service_role_key';");
  if (!serviceToken) throw new Error("The configured Galaxy delivery service key is missing");
  const response = await fetch(new URL("/functions/v1/discord-webhook-notify", baseUrl), {
    method: "POST",
    signal: AbortSignal.timeout(35_000),
    headers: { apikey: serviceToken, Authorization: `Bearer ${serviceToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ event_type: "daily_production_poster", production_day: day, posters }),
  });
  return { response, result: await response.json() };
}

if (preflight) {
  const { response, result } = await requestDelivery([]);
  if (response.status !== 400 || result.error !== "invalid_poster_request") {
    throw new Error(`The poster publisher authorization check failed: HTTP ${response.status}`);
  }
  console.log("The scheduled publisher reached the authorized Discord handler. No asset was submitted.");
  process.exit(0);
}

const sql = await readFile(new URL(period === "daily" ? "./award-wall-report.sql" : "./award-period-report.sql", import.meta.url), "utf8");
const report = sample ? { ...fixture, ranked: fixture.producers, opener: { id: "1", ap: 1250 } }
  : JSON.parse(await databaseQuery(sql.replaceAll("$START", () => `'${startDay}'`).replaceAll("$DAY", () => `'${through}'`).replaceAll("$WEEKLY", period === "weekly" ? "true" : "false")));
if (report.day !== through || !Array.isArray(report.producers) || !Array.isArray(report.ranked)) throw new Error("Incomplete production report");
const hasProduction = report.producers.length > 0 && Number(report.total_ap) > 0;
const hasGrowth = period === "daily" && (Number(report.hires?.total) >= 4 || Number(report.hires?.licensed) >= 4);
const stage = live ? "live" : "final";
const reportHash = createHash("sha256").update(period === "weekly" ? "weekly-team-awards-v4" : "award-wall-personal-recognition-v6").update(JSON.stringify(report)).digest("hex");
const manifestPath = `${album}/${day}${liveWeek ? ".live" : ""}.json`;
const galleryUrl = `${baseUrl}/storage/v1/object/galaxy-award-posters`;
async function galleryHeaders() {
  const key = (await readFile(path.join(credentials, "supabase-service-role.key"), "utf8")).trim();
  return { apikey: key, authorization: `Bearer ${key}` };
}
async function readManifest() {
  const response = await fetch(`${galleryUrl}/${manifestPath}?check=${Date.now()}`, {
    headers: await galleryHeaders(), signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json();
  if ((response.status === 404 || String(body.statusCode) === "404") && !response.ok) return null;
  if (!response.ok || body.day !== day || !Array.isArray(body.cards)) {
    throw new Error(`Could not read the award edition for ${day} (HTTP ${response.status})`);
  }
  return body;
}
async function store(objectPath, type, bytes) {
  const response = await fetch(`${galleryUrl}/${objectPath}`, {
    method: "POST", headers: { ...await galleryHeaders(), "content-type": type, "x-upsert": "true",
      "cache-control": type === "application/json" ? "0" : "31536000" },
    body: bytes, signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Could not save ${objectPath} (HTTP ${response.status})`);
}
async function savePacket(cards) {
  if (!archiveDay) return;
  await mkdir(output, { recursive: true, mode: 0o700 });
  const packet = path.join(output, "recognition-edition.json");
  const pending = packet + "." + process.pid + ".tmp";
  await writeFile(pending, JSON.stringify({ period, day, startDay, cards, stage }), { mode: 0o600 });
  await rename(pending, packet);
}
async function saveManifest(cards) {
  if (live && dayKey.format(new Date()) !== today) throw new Error("Phoenix day rolled over during rendering");
  await store(manifestPath, "application/json", JSON.stringify({ day, startDay, period, stage, reportHash, cards }));
}
const eligible = hasProduction || hasGrowth || (period === "weekly" && (report.total_ap > 0 || report.hires.total >= 16));
const previous = ((!previewToday && live) || (!eligible && (publish || galleryOnly))) ? await readManifest() : null;
if (previous?.stage === stage && previous.reportHash === reportHash) {
  console.log(`Award wall for ${day} is current.`);
  process.exit(0);
}
if (!eligible) {
  // If a posted deal is withdrawn, clear its cards. Skip never-qualified editions.
  if (previous) await saveManifest([]);
  await savePacket([]);
  console.log(`${day} has no eligible production or agency-growth milestone.`);
  process.exit(0);
}
await mkdir(output, { recursive: true, mode: 0o700 });
const art = await graphics();
const { drawProductionHeadline } = await import(pathToFileURL(path.join(repo, "shared/drawProductionHeadline.mjs")).href);
const { leaderboardAward } = await import(pathToFileURL(path.join(repo, "supabase/functions/apex-outbox-dispatcher/leaderboard-score.ts")).href);
const { teamScore } = await import(pathToFileURL(path.join(repo, "supabase/functions/apex-outbox-dispatcher/team-score.ts")).href);
const channelScore = leaderboardAward(report.total_ap, report.agent_count);
// Existing owner overrides already store the final poster amount.
const teamAward = report.saved_award_total ?? teamScore(report.total_ap);
const priorChannelRoster = new Set(report.producers.filter(p => p.ap >= 8000).slice(0, 3).map(p => p.id));
const firstMonthNames = report.producers.filter(person => person.first_month).map(person => person.name);
const featured = new Map(report.producers.map(p => [p.id, p]));
const photos = new Map();
const variations = [
  ...(period === "monthly" && report.total_ap > 0 ? [{
    milestone: { title: "Team production", value: exactDollars.format(teamAward), caption: "Recognition total", detail: "" },
    title: "Team production", file: "monthly-team-award.png", summary: exactDollars.format(teamAward) + " recognition total",
  }] : []),
  ...(period === "weekly" ? weeklyTeamAwards(report.total_ap, teamScore(0), report.hires).map(milestone => ({
    milestone, title: milestone.title, file: milestone.file, summary: [milestone.value + " " + milestone.caption.toLowerCase(), milestone.detail].filter(Boolean).join(" · "),
  })) : []),
  ...(period === "daily" && hasProduction ? [{ team: true, channel: true, title: report.headline === "One Day Production" ? "Team production" : report.headline, summary: exactDollars.format(teamAward) + " recognition total" +
    (firstMonthNames.length ? " · ★ First month: " + firstMonthNames.join(", ") : ""), file: "team-production.png" }] : []),
  ...(hasGrowth ? [{ growth: true, channel: true, title: "Agency Growth", summary: report.hires.total + " hires · " + report.hires.licensed + " licensed", file: "agency-growth.png" }] : []),
];
const entries = period === "daily" ? producerAwards(report.ranked, report.opener) : report.ranked.map(producer => {
  const leader = producer.ap === report.ranked[0].ap;
  const top = report.ranked[1]?.ap === report.ranked[0].ap ? "Co-Top Producer" : "Top Producer";
  const award = period === "weekly" ? (leader ? top + (liveWeek ? " This Week" : " of the Week") : "Weekly Achievement") : (leader ? top + " of the Month" : "Monthly Achievement");
  return { producer, award, kind: "producer", leader };
});
for (const entry of entries) {
  const producer = featured.get(entry.producer.id) ?? entry.producer;
  if (!photos.has(producer.id)) photos.set(producer.id, await profilePhoto(producer));
  const title = entry.award + " · " + producer.name;
  const summary = entry.opener ? exactDollars.format(entry.opener.ap) + " first posted annual premium"
    : exactDollars.format(producer.ap) + " posted annual premium · " + producer.deals + (producer.deals === 1 ? " deal" : " deals");
  variations.push({ ...entry, producer, title, summary, photo: photos.get(producer.id),
    channel: entry.kind === "producer" && priorChannelRoster.has(producer.id), file: entry.kind + "-" + producer.id + ".png" });
}
async function posterPng(page) {
  assertAwardPresentation(await page.locator("body").innerText());
  const shot = await page.screenshot({ animations: "disabled" });
  // The sender accepts 1 MB per PNG. Quantize the detailed engraving as one palette.
  let png = shot;
  for (const colors of [256, 128, 64, 32]) {
    if (png.length <= 1_000_000) break;
    png = execFileSync(process.env.GALAXY_FFMPEG ?? "/opt/homebrew/bin/ffmpeg", [
      "-v", "error", "-i", "pipe:0", "-filter_complex",
      `split[a][b];[a]palettegen=max_colors=${colors}[p];[b][p]paletteuse=dither=bayer:bayer_scale=3`,
      "-frames:v", "1", "-compression_level", "9", "-f", "image2pipe", "-c:v", "png", "pipe:1",
    ], { input: shot, maxBuffer: 8_000_000 });
  }
  if (png.length > 1_000_000) throw new Error(`Production artwork exceeds the attachment budget: ${png.length} bytes`);
  return png;
}

const browser = await chromium.launch();
const images = [];
const channelImages = [];
const galleryCards = [];
const videos = new Map();
try {
  const page = await browser.newPage({ viewport: { width: 824, height: 1030 }, deviceScaleFactor: 1080 / 824 });
  for (const variation of variations) {
    await page.setContent(poster({ report, art, teamAward, ...variation }));
    await page.evaluate(() => document.fonts.ready);
    let headlineBox, amountBox;
    if (variation.team) {
      const ribbon = page.locator("#production-headline");
      await ribbon.evaluate(drawProductionHeadline, { text: variation.title });
      const box = await ribbon.boundingBox();
      const amountTop = await page.locator(".team .logo").evaluate(el => el.getBoundingClientRect().bottom + 4);
      const y = Math.ceil(amountTop * 1080 / 824);
      amountBox = { x: 0, y, width: 1080, height: Math.floor(box.y * 1080 / 824) - y };

      headlineBox = Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * 1080 / 824)]));
    }
    const file = path.join(output, variation.file);
    const png = await posterPng(page);
    await writeFile(file, png);
    images.push(png.toString("base64"));
    if ((!galleryOnly || archiveChannelArt) && !previewToday && variation.channel) {
      let publicPng = png;
      if (!variation.growth) {
        await page.setContent(poster({ report, art, teamAward, ...variation, channelScore }));
        await page.evaluate(() => document.fonts.ready);
        if (variation.team) {
          await page.locator("#production-headline").evaluate(drawProductionHeadline, { text: "Team deals" });
        }
        publicPng = await posterPng(page);
      }
      await writeFile(path.join(output, "discord-" + variation.file), publicPng);
      channelImages.push(publicPng.toString("base64"));
    }
    const hash = createHash("sha256").update(png).digest("hex");
    let videoPath;
    if (variation.video) {
      const video = await renderProducerHighlight(browser, output, { art, day, producer: variation.producer, photo: variation.photo });
      videoPath = `${artPrefix}/${createHash("sha256").update(video).digest("hex")}.mp4`;
      videos.set(videoPath, video);
    }
    assertAwardPresentation(variation.title + "\n" + variation.summary);
    galleryCards.push({ ...(headlineBox ? { headlineBox, recognition: { box: amountBox, amount: teamAward } } : {}),
      ...(variation.producer ? { producerId: variation.producer.id, name: variation.producer.name, ap: variation.producer.ap,
        deals: variation.producer.deals, kind: variation.kind, honor: variation.award, leader: variation.leader ?? false } : {}),
      ...(videoPath ? { videoPath } : {}), title: variation.title, summary: variation.summary, path: `${artPrefix}/${hash}.png` });
  }
} finally {
  await browser.close();
}
async function saveGalleryEdition() {
  for (const [index, card] of galleryCards.entries()) {
    await store(card.path, "image/png", Buffer.from(images[index], "base64"));
  }
  for (const [videoPath, bytes] of videos) await store(videoPath, "video/mp4", bytes);
  // Readers discover an edition only after every referenced image is in storage.
  await saveManifest(galleryCards);
  await savePacket(galleryCards);
  console.log(`Saved ${galleryCards.length} verified gallery posters for ${day}.`);
}
async function deliverToDiscord() {
  const { response, result } = await requestDelivery(channelImages);
  // A previous run can lose the HTTP response after the sender records delivery.
  let receipt = result.provider_message_id;
  if (response.ok && result.reason === "date_already_claimed_or_invalid") {
    receipt = await databaseQuery(`select provider_message_id from galaxy_operations.production_poster_delivery where production_day='${day}'::date and delivered_at is not null`);
  } else if (!response.ok || !result.ok) {
    throw new Error(`Discord poster has no delivery receipt: HTTP ${response.status} ${result.reason ?? result.error ?? "unknown"}`);
  }
  if (!/^\d{16,22}$/.test(String(receipt))) throw new Error("Missing provider message ID");
  await writeFile(path.join(output, "delivery.json"), JSON.stringify({ day, message_id: receipt }) + "\n", { mode: 0o600 });
  console.log(`Published ${channelImages.length} poster(s) for ${day}.`);
}

// Each destination can complete independently. A failed gallery write is safe to retry with --gallery-only.
const deliveries = [];
if (publish || galleryOnly) deliveries.push(saveGalleryEdition());
if (publish) deliveries.push(deliverToDiscord());
const results = await Promise.allSettled(deliveries);
const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
if (failures.length) throw new AggregateError(failures, "Poster delivery incomplete");
if (!publish) console.log(`Rendered ${images.length} poster(s) into ${output}.`);
