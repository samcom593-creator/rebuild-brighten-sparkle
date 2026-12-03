import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

const html = value => String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const currency = new Intl.NumberFormat("en-US", { style:"currency", currency:"USD" });
function frame({ art, photo, producer, day }, scene) {
  const date = new Intl.DateTimeFormat("en-US", { dateStyle:"long", timeZone:"UTC" }).format(new Date(day + "T12:00:00Z"));
  const name = html(producer.name);
  const lines = [
    `<div class="portrait"><img src="${photo || art.emblem}" alt=""></div><h1>${name}</h1><p class="kicker">Producer spotlight</p>`,
    `<p class="eyebrow">${name}</p><h1 class="number">${producer.deals}</h1><p class="kicker">${producer.deals === 1 ? "Posted deal" : "Posted deals"}</p>`,
    `<p class="eyebrow">${name}</p><h1 class="total">${currency.format(producer.ap)}</h1><p class="kicker">Posted annual premium</p><p class="honor">Above &amp; Beyond</p>`,
  ];
  return `<!doctype html><meta charset="utf-8"><style>
  @font-face{font-family:Hanken;src:url('${art.font}');font-weight:100 900}*{box-sizing:border-box}
  body{margin:0;width:720px;height:1280px;font:700 32px Hanken,sans-serif;color:#fff3dc;background:#1a0709}
  main{position:relative;height:100%;text-align:center;padding:72px 48px 90px;display:flex;flex-direction:column;align-items:center;
    background:linear-gradient(180deg,#180207aa,#14020538 45%,#190307da),url('${art.artwork}') center/cover}
  .brand{width:290px;height:100px;object-fit:contain}section{width:100%;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center}
  h1,p{margin:0}.portrait{width:310px;height:310px;border:2px solid #e7c68a;border-radius:50%;background:#26080e;overflow:hidden;margin-bottom:42px}
  .portrait img{width:100%;height:100%;object-fit:${photo ? "cover" : "contain"}}
  h1{font-size:86px;line-height:.96;letter-spacing:-.045em;overflow-wrap:anywhere}.number{font-size:274px}.total{font-size:clamp(56px,12vw,91px);white-space:nowrap}
  .eyebrow{margin-bottom:48px;font-size:38px}.kicker{margin-top:30px;text-transform:uppercase;letter-spacing:.11em;font-size:25px;color:#ffdd98}
  .honor{border-block:2px solid #bc3b4b;padding:12px 24px;margin-top:68px;text-transform:uppercase;letter-spacing:.16em;font-size:28px}
  footer{font-size:24px;letter-spacing:.065em;color:#f5dfc7}
  </style><main><img class="brand" src="${art.logo}"><section>${lines[scene]}</section><footer>${html(date)}</footer></main>`;
}

// Encode once per producer result, then reuse the identical clip on unchanged standings.
export async function renderProducerHighlight(browser, output, data) {
  const digest = createHash("sha256").update("galaxy-highlight-v1").update(JSON.stringify([
    data.day, data.producer.id, data.producer.name, data.producer.ap, data.producer.deals, data.photo,
  ])).digest("hex");
  const cache = path.join(output, "highlights");
  await mkdir(cache, { recursive:true, mode:0o700 });
  const file = path.join(cache, digest + ".mp4");
  try { return await readFile(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const temp = await mkdtemp(path.join(cache, ".render-"));
  const page = await browser.newPage({ viewport:{ width:720, height:1280 }, deviceScaleFactor:1 });
  try {
    const inputs = [];
    for (let i = 0; i < 3; i++) {
      await page.setContent(frame(data, i), { waitUntil:"load" });
      await page.evaluate(() => document.fonts.ready);
      const shot = path.join(temp, i + ".png");
      await page.screenshot({ path:shot });
      inputs.push("-i", shot);
    }
    const shots = [0,1,2].map(i => `[${i}:v]scale=1440:2560,zoompan=z='1+on*0.0005':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=81:s=720x1280:fps=30,format=yuv420p[s${i}]`);
    const motion = [...shots, "[s0][s1]xfade=transition=fade:duration=0.3:offset=2.4[a]",
      "[a][s2]xfade=transition=fade:duration=0.3:offset=4.8,format=yuv420p[v]"].join(";");
    const sound = "aevalsrc=0.13*sin(2*PI*130.81*t)*exp(-2.2*t)+0.09*sin(2*PI*196*t)*exp(-2.8*abs(t-2.5))+0.09*sin(2*PI*261.63*t)*exp(-2.0*abs(t-4.9)):s=48000:d=7.5";
    const target = path.join(temp, "highlight.mp4");
    execFileSync(process.env.GALAXY_FFMPEG ?? "/opt/homebrew/bin/ffmpeg", ["-nostdin","-hide_banner","-loglevel","error",...inputs,
      "-f","lavfi","-i",sound,"-filter_complex",motion,"-map","[v]","-map","3:a","-t","7.5","-c:v","libx264","-preset","fast",
      "-crf","22","-pix_fmt","yuv420p","-c:a","aac","-b:a","96k","-movflags","+faststart",target], { timeout:90_000 });
    const bytes = await readFile(target);
    if (bytes.length < 1000 || bytes.length > 12_000_000 || bytes.toString("ascii",4,8) !== "ftyp") throw new Error("Invalid producer highlight");
    await rename(target, file);
    return bytes;
  } finally { await page.close(); await rm(temp, { recursive:true, force:true }); }
}
