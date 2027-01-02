// Actual AuthProvider + ProtectedRoute + Dashboard/MyLeads browser startup gate.
// Only Supabase transport is synthetic. Before/after policy replies are explicit;
// timings describe this controlled browser run, never production latency.
import fs from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { chromium } from "playwright";

const directory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(directory, "../..");
const output = path.resolve(process.env.VISUAL_QA_DIR || path.join(project, "artifacts/visual-qa"), "startup");
const runtime = await fs.mkdtemp(path.join(os.tmpdir(), "galaxy-startup-qa-"));
const buildOnly = process.argv.includes("--build-only");
// Historical policy fixture, not the moving PR base. Verify core explicitly
// fetches this pinned commit; changing it also requires reviewing the old-policy
// transport replies and the expected course-blocked baseline result.
const baselineRef = process.env.GALAXY_STARTUP_BASE || "f5de63ce7117d1a9c40e12a161e8d603c35889fc";
let baselineSha;
let server;
let browser;
const results = [];
await fs.mkdir(output, { recursive: true });

try {
  baselineSha = execFileSync("git", ["rev-parse", "--verify", `${baselineRef}^{commit}`], { cwd: project, encoding: "utf8" }).trim();
  const baselineSource = path.join(runtime, "baseline-source");
  await fs.mkdir(baselineSource, { recursive: true });
  execFileSync("tar", ["-x", "-C", baselineSource], { input: execFileSync("git", ["archive", baselineSha, "src"], { cwd: project, maxBuffer: 100 * 1024 * 1024 }) });
  for (const variant of ["current", "baseline"]) {
    const bundleDirectory = path.join(runtime, variant);
    await build({
    absWorkingDir: project, entryPoints: [path.join(directory, "startup-fixture.tsx")],
    outdir: bundleDirectory, entryNames: "bundle", bundle: true, splitting: true, format: "esm",
    platform: "browser", jsx: "automatic", target: "es2020",
    define: { "__STARTUP_BASELINE__": JSON.stringify(variant === "baseline"), "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env": JSON.stringify({ MODE: "production", PROD: true, DEV: false }) },
    loader: { ".png": "file", ".jpg": "file", ".webp": "file", ".svg": "file", ".mp4": "file" },
    plugins: [{ name: "startup-supabase-transport-only", setup(builder) {
      if (variant === "baseline") builder.onLoad({ filter: /\.[cm]?[tj]sx?$/ }, async args => {
        if (!args.path.startsWith(path.join(project, "src") + path.sep)) return;
        const historical = path.join(baselineSource, path.relative(project, args.path));
        if (!existsSync(historical)) return; // New LeadAccessGate is excluded from the baseline route above.
        return { contents: await fs.readFile(historical, "utf8"), loader: args.path.endsWith(".tsx") ? "tsx" : args.path.endsWith(".jsx") ? "jsx" : args.path.endsWith(".ts") ? "ts" : "js", resolveDir: path.dirname(args.path) };
      });
      builder.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: path.join(directory, "startup-supabase.ts") }));
      builder.onResolve({ filter: /^@\// }, (args) => {
        const base = path.join(project, "src", args.path.slice(2));
        const file = [base, `${base}.tsx`, `${base}.ts`, `${base}.css`, `${base}/index.ts`, `${base}/index.tsx`]
          .find(candidate => existsSync(candidate) && statSync(candidate).isFile());
        if (!file) throw new Error(`Unresolved startup import: ${args.path}`);
        return { path: file };
      });
    } }], logLevel: "warning",
  });
    execFileSync(process.execPath, [path.join(project, "node_modules/tailwindcss/lib/cli.js"),
    "-c", path.join(project, "tailwind.config.ts"), "-i", path.join(project, "src/index.css"),
    "-o", path.join(bundleDirectory, "base.css")], { cwd: project, stdio: "pipe" });
    await fs.writeFile(path.join(bundleDirectory, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${variant}/base.css"></head><body><div id="root"></div><script type="module" src="/${variant}/bundle.js"></script></body></html>`);
  }
  if (buildOnly) {
    await fs.writeFile(path.join(output, "build.json"), JSON.stringify({ built: true, synthetic: true, browserRun: false, baselineSha, actualComponents: ["AuthProvider", "ProtectedRoute", "LeadAccessGate", "Dashboard", "MyLeads"] }, null, 2));
    console.log("Actual-auth startup fixture built; browser timings were not measured.");
  } else {
    server = http.createServer(async (request, response) => {
      const pathname = new URL(request.url || "/", "http://localhost").pathname;
      const file = /^\/(current|baseline)\/startup$/.test(pathname) ? path.join(runtime, pathname.split("/")[1], "index.html")
        : pathname.startsWith("/fonts/") ? path.join(project, "public", pathname)
        : path.join(runtime, pathname);
      if (!file.startsWith(runtime + path.sep) && !file.startsWith(path.join(project, "public/fonts") + path.sep)) { response.writeHead(404); response.end(); return; }
      try {
        const content = await fs.readFile(file);
        response.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "application/octet-stream");
        response.end(content);
      } catch { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    for (const [device, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
      for (const target of ["dashboard", "leads"]) {
        // The same licensed identity has zero passed course receipts in both
        // versions. Historical policy blocks its entire workspace; do not turn
        // that denied result into an invented click-to-usable measurement.
        {
          const name = `${device}-${target}-baseline-course-blocked`;
          const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
          const page = await context.newPage();
          const errors = [], external = [], problems = [];
          let evidence;
          page.on("pageerror", error => errors.push(error.message));
          await page.route("**/*", route => {
            if (route.request().url().startsWith(origin + "/")) return route.continue();
            external.push(route.request().url()); return route.abort();
          });
          try {
            await page.goto(`${origin}/baseline/startup?target=${target}&scenario=slow-profile`);
            await page.getByRole("button", { name: "Open workspace", exact: true }).click();
            await page.getByRole("heading", { name: "Free sales course", exact: true }).waitFor({ timeout: 3_000 });
            await page.waitForFunction(() => performance.now() - window.__startupQa.startedAt >= 2100);
            evidence = await page.evaluate(() => ({ ...window.__startupQa, observedAt: performance.now() }));
            if (evidence.mounts.length || evidence.inventoryReads.length) problems.push("Baseline course-blocked identity entered a private page");
            if (evidence.profileSettledAt) problems.push("Baseline optional profile unexpectedly resolved inside the observation window");
            await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
          } catch (error) { problems.push(error.message); }
          finally {
            if (errors.length) problems.push(...errors);
            if (external.length) problems.push("Baseline attempted an external request");
            results.push({ name, synthetic: true, sourceSha: baselineSha, usable: false, clickToUsableMs: null,
              reason: "Historical workspace admission requires the incomplete sales course", evidence, errors, external, problems });
            await context.close();
          }
        }
        for (const scenario of ["slow-profile", "membership-stall"]) {
          const name = `${device}-${target}-${scenario}`;
          const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
          const page = await context.newPage();
          const errors = [], external = [], problems = [];
          let evidence, clickToUsableMs, recoveryMs, deadlineObservedMs;
          page.on("pageerror", error => errors.push(error.message));
          await page.route("**/*", route => {
            if (route.request().url().startsWith(origin + "/")) return route.continue();
            external.push(route.request().url()); return route.abort();
          });
          try {
            await page.goto(`${origin}/current/startup?target=${target}&scenario=${scenario}`);
            await page.getByRole("button", { name: "Open workspace", exact: true }).click();
            const ready = async () => {
              if (target === "dashboard") {
                await page.getByRole("heading", { name: /^Welcome back,/ }).waitFor({ timeout: 12_000 });
                // PageHeader intentionally discloses secondary actions on
                // phones. Exercise that real control; its click stays inside
                // the same click-to-usable/recovery measurement below.
                if (device === "mobile") {
                  const header = page.locator("header").filter({ has: page.getByRole("heading", { name: /^Welcome back,/ }) });
                  await header.getByRole("button", { name: "More (1)", exact: true }).click();
                }
                await page.getByRole("link", { name: "Log numbers", exact: true }).waitFor({ timeout: 2_000 });
              } else {
                await page.getByRole("heading", { name: "My Leads", exact: true }).waitFor({ timeout: 12_000 });
                await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent?.trim() === "Refresh leads" && !button.disabled), undefined, { timeout: 2_000 });
              }
            };
            if (scenario === "membership-stall") {
              await page.getByRole("heading", { name: "Account access couldn’t be checked", exact: true }).waitFor({ timeout: 12_000 });
              const closed = await page.evaluate(() => ({ ...window.__startupQa, now: performance.now() }));
              deadlineObservedMs = closed.now - closed.startedAt;
              if (closed.mounts.length || closed.inventoryReads.length) problems.push("Private page mounted before membership recovered");
              if (deadlineObservedMs < 7_900) problems.push("The actual membership deadline was not exercised");
              await page.screenshot({ path: path.join(output, `${name}-closed.png`), fullPage: true });
              await page.getByRole("button", { name: "Retry access check", exact: true }).evaluate(button => button.addEventListener("click", () => { window.__startupRetryAt = performance.now(); }, { once: true }));
              await page.getByRole("button", { name: "Retry access check", exact: true }).click();
              await ready();
              recoveryMs = await page.evaluate(() => performance.now() - window.__startupRetryAt);
              if (recoveryMs >= 2000) problems.push(`Recovery took ${Math.round(recoveryMs)}ms (limit 2000ms)`);
            } else {
              await ready();
              const usable = await page.evaluate(() => ({ ...window.__startupQa, now: performance.now() }));
              clickToUsableMs = usable.now - usable.startedAt;
              if (clickToUsableMs >= 2000) problems.push(`Click-to-usable took ${Math.round(clickToUsableMs)}ms (limit 2000ms)`);
              if (usable.profileSettledAt) problems.push("Optional profile resolved before usability was measured");
              if (target === "dashboard" && usable.inventoryReads.length) problems.push("New agent Home fetched lead inventory before course clearance");
            }
            await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
            // Exercise a real page control after measuring readiness.
            if (target === "dashboard") {
              await page.getByRole("link", { name: "Log numbers", exact: true }).click();
              await page.waitForFunction(() => window.__startupQa.pathname === "/numbers");
            } else {
              const count = await page.evaluate(() => window.__startupQa.inventoryReads.length);
              await page.getByRole("button", { name: "Refresh leads", exact: true }).click();
              await page.waitForFunction(previous => window.__startupQa.inventoryReads.length > previous, count);
            }
            await page.waitForFunction(() => window.__startupQa.profileSettledAt > 0, undefined, { timeout: 9_000 });
            evidence = await page.evaluate(() => window.__startupQa);
            if (evidence.profileSettledAt - evidence.profileRequestedAt < 6_490) problems.push("Profile did not stall for 6500ms");
            if (evidence.mounts.some(mount => mount.at < evidence.membershipSettledAt)) problems.push("Private page mounted before membership confirmation");
            if (!evidence.signInChecks) problems.push("Workspace opened without the sign-in check");
            if (evidence.mounts.some(mount => mount.at < evidence.signInCheckSettledAt)) problems.push("Private page mounted before the sign-in check settled");
            if (target === "leads" && evidence.inventoryReads.some(at => at < evidence.leadAccessSettledAt)) problems.push("Lead inventory fetched before the access verdict");
            if (evidence.unexpectedWrites.length) problems.push(`Unexpected write attempts: ${evidence.unexpectedWrites.join(", ")}`);
          } catch (error) {
            problems.push(error.message);
            evidence ??= await page.evaluate(() => window.__startupQa).catch(() => null);
            await page.screenshot({ path: path.join(output, `${name}-failed.png`), fullPage: true })
              .catch(captureError => problems.push(`Failure screenshot unavailable: ${captureError.message}`));
          }
          finally {
            if (errors.length) problems.push(...errors);
            if (external.length) problems.push("Fixture attempted an external request");
            results.push({ name, synthetic: true, actualAuthAndPages: true, clickToUsableMs, recoveryMs, deadlineObservedMs, evidence, errors, external, problems });
            await context.close();
          }
        }
      }
    }
    const failures = results.filter(result => result.problems.length);
    await fs.writeFile(path.join(output, "metrics.json"), JSON.stringify({ synthetic: true, baselineSha,
      comparison: "Historical source and explicit historical admission=false for zero saved course passes versus patched source and workspace admission=true. Dashboard identity is a novice; Leads identity has a prior sale and verified license. Neither identity has passed course receipts. Before is blocked, so no before usability latency exists.",
      profileDelayMs: 6500, membershipDelayMs: 500, thresholdMs: 2000, failures: failures.length, results }, null, 2));
    if (failures.length) throw new Error(`Actual-auth startup QA failed ${failures.length} scenario(s); see startup/metrics.json`);
    console.log(`Actual-auth startup QA passed ${results.length} scenarios; ${path.relative(project, output)}`);
  }
} catch (error) {
  await fs.writeFile(path.join(output, "failure.txt"), String(error?.stack || error));
  console.error(error?.message || String(error));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await fs.rm(runtime, { recursive: true, force: true });
}
