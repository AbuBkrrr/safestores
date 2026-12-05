// The scanner clean-up in plain JavaScript, for computers without ImageMagick
// (the Windows app): grey → shadows and paper colour flattened to white →
// contrast → straightened → background around the page trimmed. Same steps as
// the server's ImageMagick pipeline in ocr.js.
const fs = require('fs');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 1024, maxResolutionInMP: 200 });
  if (buf.slice(1, 4).toString() === 'PNG') return PNG.sync.read(buf);
  return null; // other formats are read as they are
}

/** RGBA → grey (0..1), shrunk so the long side is at most `max` pixels (area average). */
function grey(img, max = 2400) {
  const { width: W, height: H, data } = img;
  const k = Math.max(1, Math.ceil(Math.max(W, H) / max));
  const w = Math.floor(W / k); const h = Math.floor(H / k);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let s = 0;
    for (let yy = 0; yy < k; yy += 1) for (let xx = 0; xx < k; xx += 1) {
      const i = ((y * k + yy) * W + (x * k + xx)) * 4;
      s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    out[y * w + x] = s / (k * k * 255);
  }
  return { w, h, px: out };
}

/** Box blur (three passes ≈ a soft Gaussian), via running sums. */
function blur({ w, h, px }, r) {
  let a = Float32Array.from(px); const b = new Float32Array(w * h);
  for (let pass = 0; pass < 3; pass += 1) {
    for (let y = 0; y < h; y += 1) { // rows
      let s = 0; const o = y * w;
      for (let x = -r; x <= r; x += 1) s += a[o + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x += 1) { b[o + x] = s / (2 * r + 1); s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x += 1) { // columns
      let s = 0;
      for (let y = -r; y <= r; y += 1) s += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y += 1) { a[y * w + x] = s / (2 * r + 1); s += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]; }
    }
  }
  return a;
}

/** Small tilt of the text lines, in degrees (the angle where the rows of text line up best). */
function skew({ w, h, px }) {
  const step = Math.max(1, Math.round(Math.max(w, h) / 700)); const pts = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (px[y * w + x] < 0.5) pts.push(x, y);
  if (pts.length < 40) return 0;
  let best = 0; let bestScore = -1;
  for (let deg = -6; deg <= 6.001; deg += 0.25) {
    const t = (deg * Math.PI) / 180; const sin = Math.sin(t); const cos = Math.cos(t);
    const rows = new Map();
    for (let i = 0; i < pts.length; i += 2) { const r = Math.round((pts[i + 1] * cos - pts[i] * sin) / step); rows.set(r, (rows.get(r) || 0) + 1); }
    let score = 0; for (const v of rows.values()) score += v * v;
    if (score > bestScore) { bestScore = score; best = deg; }
  }
  return best;
}

function rotate({ w, h, px }, deg) {
  if (!deg) return { w, h, px };
  const t = (deg * Math.PI) / 180; const sin = Math.sin(t); const cos = Math.cos(t);
  const W = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin)); const H = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
  const out = new Float32Array(W * H).fill(1);
  const cx = w / 2; const cy = h / 2; const CX = W / 2; const CY = H / 2;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const dx = x - CX; const dy = y - CY;
    const sx = dx * cos - dy * sin + cx; const sy = dx * sin + dy * cos + cy;
    const x0 = Math.floor(sx); const y0 = Math.floor(sy);
    if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
    const fx = sx - x0; const fy = sy - y0; const i = y0 * w + x0;
    out[y * W + x] = px[i] * (1 - fx) * (1 - fy) + px[i + 1] * fx * (1 - fy) + px[i + w] * (1 - fx) * fy + px[i + w + 1] * fx * fy;
  }
  return { w: W, h: H, px: out };
}

/** Cut the empty margin around the printing, then add a clean white border. */
function trim({ w, h, px }, border = 30) {
  const dark = (v) => v < 0.55;
  const rowHas = (y) => { let n = 0; for (let x = 0; x < w; x += 1) if (dark(px[y * w + x])) n += 1; return n > w * 0.002; };
  const colHas = (x) => { let n = 0; for (let y = 0; y < h; y += 1) if (dark(px[y * w + x])) n += 1; return n > h * 0.002; };
  let top = 0; while (top < h - 1 && !rowHas(top)) top += 1;
  let bot = h - 1; while (bot > top && !rowHas(bot)) bot -= 1;
  let left = 0; while (left < w - 1 && !colHas(left)) left += 1;
  let right = w - 1; while (right > left && !colHas(right)) right -= 1;
  if (bot - top < 20 || right - left < 20) { top = 0; bot = h - 1; left = 0; right = w - 1; }
  const W = right - left + 1 + 2 * border; const H = bot - top + 1 + 2 * border;
  const out = new Float32Array(W * H).fill(1);
  for (let y = top; y <= bot; y += 1) for (let x = left; x <= right; x += 1) out[(y - top + border) * W + (x - left + border)] = px[y * w + x];
  return { w: W, h: H, px: out };
}

/** Clean a photo of a document. Writes a PNG at `outFile`; false if the photo could not be decoded. */
function cleanImage(inFile, outFile) {
  const img = decode(fs.readFileSync(inFile));
  if (!img) return false;
  let g = grey(img);
  const bg = blur(g, Math.max(8, Math.round(Math.max(g.w, g.h) / 100))); // the paper, shadows and all
  const px = new Float32Array(g.w * g.h);
  for (let i = 0; i < px.length; i += 1) px[i] = Math.min(1, g.px[i] / Math.max(bg[i], 0.02)); // flat-field: paper → white
  // Contrast that follows the ink: the darkest 1% of the page becomes black, so faded or thermal print comes out dark too.
  const hist = new Uint32Array(256); for (let i = 0; i < px.length; i += 1) hist[Math.round(px[i] * 255)] += 1;
  let lo = 0; for (let n = 0; lo < 255 && n + hist[lo] < px.length * 0.01; lo += 1) n += hist[lo];
  lo = Math.min(lo / 255, 0.6); const hi = 0.92;
  for (let i = 0; i < px.length; i += 1) px[i] = Math.min(1, Math.max(0, (px[i] - lo) / (hi - lo)));
  g = { ...g, px };
  g = trim(rotate(g, skew(g)));
  const png = new PNG({ width: g.w, height: g.h, colorType: 0, inputColorType: 0, inputHasAlpha: false, bitDepth: 8 });
  const buf = Buffer.alloc(g.w * g.h);
  for (let i = 0; i < buf.length; i += 1) buf[i] = Math.round(g.px[i] * 255);
  png.data = buf;
  fs.writeFileSync(outFile, PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
  return true;
}

module.exports = { cleanImage, skew };
