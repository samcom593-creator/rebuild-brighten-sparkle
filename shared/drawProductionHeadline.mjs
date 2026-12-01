// Used by Playwright's nightly renderer and the studio's PNG exporter. Keep
// this function self-contained so Playwright can evaluate it on the poster canvas.
export function drawProductionHeadline(canvas, { text, x = 0, y = 0, width = canvas.width, height = canvas.height }) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The headline canvas is unavailable");
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(width / 960, height / 88);
  // Opaque to let a saved edit replace every pixel of the original lettering.
  ctx.fillStyle = "#19070a";
  ctx.fillRect(0, 0, 960, 88);
  const color = ctx.createLinearGradient(0, 0, 960, 60);
  color.addColorStop(0, "#39040d");
  color.addColorStop(0.34, "#a91426");
  color.addColorStop(1, "#480711");
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(24, 3); ctx.lineTo(957, 3); ctx.lineTo(935, 85); ctx.lineTo(3, 85); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ed4d52";
  ctx.fillRect(25, 3, 931, 2);
  ctx.fillRect(3, 83, 931, 2);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const label = text === "One Day Production" ? "ONE DAY PRODUCTION" : text;
  const setSize = size => { ctx.font = 'italic 800 ' + size + 'px "Hanken Grotesk", sans-serif'; };
  let size = 54;
  setSize(size);
  while (size > 29 && ctx.measureText(label).width > 865) setSize(--size);
  ctx.fillStyle = "#fff3dd";
  ctx.shadowColor = "#33050a";
  ctx.shadowOffsetY = 2;
  if (ctx.measureText(label).width <= 865) {
    ctx.fillText(label, 480, 47, 865);
  } else {
    const words = label.split(/\s+/u);
    const pieces = words.length > 1 ? words : Array.from(label);
    const joiner = words.length > 1 ? " " : "";
    let split = 1, best = Infinity;
    for (let i = 1; i < pieces.length; i++) {
      const left = ctx.measureText(pieces.slice(0, i).join(joiner)).width;
      const right = ctx.measureText(pieces.slice(i).join(joiner)).width;
      if (Math.max(left, right) < best) { best = Math.max(left, right); split = i; }
    }
    ctx.fillText(pieces.slice(0, split).join(joiner), 480, 28, 865);
    ctx.fillText(pieces.slice(split).join(joiner), 480, 62, 865);
  }
  ctx.restore();
}
