// Synthetic browser check. Run with PHONE_QA_DIR=/absolute/output node scripts/phone-license-qa/run.mjs.
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
const directory = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(directory, "../..");
const output = path.resolve(process.env.PHONE_QA_DIR || "artifacts/phone-license-qa");
const runtime = await fs.mkdtemp(path.join(os.tmpdir(), "galaxy-phone-qa-"));
const results = [];
let server;
let browser;
await fs.mkdir(output, { recursive: true });
try {
  await build({ absWorkingDir: project, entryPoints: [path.join(directory, "fixture.tsx")],
    outfile: path.join(runtime, "bundle.js"), bundle: true, format: "esm", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{}' },
    plugins: [{ name: "synthetic-backend", setup(builder) {
      builder.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: path.join(directory, "data.ts") }));
      builder.onResolve({ filter: /^@\/hooks\/useAuth$/ }, () => ({ path: "auth", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `
        const auth = { user: { id: "operator" }, isAdmin: true, isManager: false, isVa: false, isVaManager: false, isRecruiter: false, hasRole: () => false };
        export const useAuth = () => auth;
        export const useOptionalAuth = useAuth;
      `, loader: "js" }));
      builder.onResolve({ filter: /^@\// }, ({ path: name }) => {
        const base = path.join(project, "src", name.slice(2));
        const file = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`].find(existsSync);
        if (!file) throw new Error(`Missing fixture import ${name}`);
        return { path: file };
      });
    } }], logLevel: "warning",
  });
  execFileSync(process.execPath, [path.join(project, "node_modules/tailwindcss/lib/cli.js"), "-c", "tailwind.config.ts", "-i", "src/index.css", "-o", path.join(runtime, "base.css")], { cwd: project, stdio: "pipe" });
  await fs.writeFile(path.join(runtime, "index.html"), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/base.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
  server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const file = pathname === "/" ? path.join(runtime, "index.html") : ["/base.css", "/bundle.js"].includes(pathname) ? path.join(runtime, pathname) : pathname.startsWith("/fonts/") ? path.join(project, "public", pathname) : null;
    if (!file || !existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.setHeader("Content-Type", pathname.endsWith(".js") ? "text/javascript" : pathname.endsWith(".css") ? "text/css" : pathname.endsWith(".woff2") ? "font/woff2" : "text/html");
    response.end(await fs.readFile(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const device of [
    { name: "desktop", engine: chromium, viewport: { width: 1440, height: 1000 }, isMobile: false, hasTouch: false },
    { name: "phone", engine: webkit, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ]) {
    browser = await device.engine.launch({ headless: true });
    const context = await browser.newContext({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch, reducedMotion: "reduce" });
    await context.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    for (const scene of ["team", "worklist", "pipeline", "hires"]) {
      console.log(`Checking ${device.name} ${scene}`);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(`${origin}/?scene=${scene}`);
      const number = page.getByRole("link", { name: /^Call Alex Licensed at/ });
      await number.first().waitFor({ timeout: 10000 }).catch(async error => {
        await fs.writeFile(path.join(output, `${device.name}-${scene}-failure.txt`), JSON.stringify({ errors, body: await page.locator("body").innerText() }));
        throw error;
      });
      assert.equal(await page.getByRole("combobox", { name: "License status", exact: true }).count(), 1);
      const href = await number.first().getAttribute("href");
      assert(device.hasTouch ? href === "tel:+16025550101" : decodeURIComponent(decodeURIComponent(href)).includes("voice.google.com/calls?a=nc,+16025550101"));
      assert.equal(await number.first().innerText(), "(602) 555-0101");
      for (const [value, present, absent] of [
        ["licensed", "Alex Licensed", "Blair Unlicensed"],
        ["unlicensed", "Blair Unlicensed", "Alex Licensed"],
        ["pending", "Casey Pending", "Alex Licensed"],
      ]) {
        await page.getByRole("combobox", { name: "License status", exact: true }).selectOption(value);
        await page.getByRole("link", { name: new RegExp(`^Call ${present} at`) }).first().waitFor();
        const list = scene === "worklist" ? page.getByRole("list", { name: "Queue", exact: true }) : page.locator("main");
        await list.getByRole("link", { name: new RegExp(`^Call ${absent} at`) }).waitFor({ state: "detached" });
      }
      await page.getByRole("combobox", { name: "License status", exact: true }).selectOption("all");
      await page.getByRole("link", { name: /^Call Alex Licensed at/ }).first().waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      assert.equal(overflow, false, `${device.name} ${scene} overflows`);
      assert.deepEqual(errors, [], `${device.name} ${scene} browser errors`);
      await page.screenshot({ path: path.join(output, `${device.name}-${scene}.png`), fullPage: true });
      await page.evaluate(() => document.addEventListener("click", event => {
        const link = event.target.closest("a");
        if (link?.getAttribute("aria-label")?.startsWith("Call ")) {
          event.preventDefault();
          document.body.dataset.callTarget = link.href;
        }
      }, { capture: true }));
      await number.first().click();
      assert.equal(await page.locator("body").getAttribute("data-call-target"), href);
      results.push({ tap: "passed", device: device.name, scene, licenseFilters: "passed", phoneLink: href, overflow, errors });
      await page.close();
    }
    await browser.close(); browser = null;
  }
  await fs.writeFile(path.join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log(`PASS: ${results.length} desktop/phone scenes, phone links, all license filters, zero overflow or browser errors. Synthetic data only.`);
} finally {
  await browser?.close();
  await new Promise(resolve => server ? server.close(resolve) : resolve());
  await fs.rm(runtime, { recursive: true, force: true });
}
