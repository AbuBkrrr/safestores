// Tidy a product photo before it is saved: square crop around the centre,
// resized for the shop, colours and contrast stretched (dull phone photos
// look clean), a little extra colour and sharpness. Pure canvas, works offline.

const MAX = 1024;

/** Draw an image / video / canvas into a square canvas of the centre. */
function squareOf(src, zoom = 0.92) {
  const sw = src.videoWidth || src.naturalWidth || src.width;
  const sh = src.videoHeight || src.naturalHeight || src.height;
  const side = Math.min(sw, sh) * zoom;
  const out = Math.min(MAX, Math.round(side));
  const c = document.createElement('canvas'); c.width = out; c.height = out;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, out, out);
  return c;
}

/** Auto levels (per channel 0.5%–99.5%), +12% saturation, light sharpening. */
function enhance(c) {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, c.width, c.height); const d = img.data; const n = d.length / 4;
  const lo = [0, 0, 0]; const hi = [255, 255, 255];
  for (let ch = 0; ch < 3; ch += 1) {
    const h = new Uint32Array(256);
    for (let i = ch; i < d.length; i += 4) h[d[i]] += 1;
    let acc = 0; let a = 0; while (a < 255 && (acc += h[a]) < n * 0.005) a += 1;
    acc = 0; let b = 255; while (b > 0 && (acc += h[b]) < n * 0.005) b -= 1;
    if (b - a > 40) { lo[ch] = a; hi[ch] = b; } // leave flat / tiny-range images alone
  }
  const lut = [0, 1, 2].map((ch) => { const t = new Uint8ClampedArray(256); for (let v = 0; v < 256; v += 1) t[v] = ((v - lo[ch]) * 255) / (hi[ch] - lo[ch]); return t; });
  for (let i = 0; i < d.length; i += 4) {
    let r = lut[0][d[i]]; let g = lut[1][d[i + 1]]; let bl = lut[2][d[i + 2]];
    const y = 0.299 * r + 0.587 * g + 0.114 * bl;
    r = y + (r - y) * 1.12; g = y + (g - y) * 1.12; bl = y + (bl - y) * 1.12;
    d[i] = r; d[i + 1] = g; d[i + 2] = bl;
  }
  // Unsharp mask (3×3), mild.
  const w = c.width; const hgt = c.height; const src = new Uint8ClampedArray(d);
  for (let y = 1; y < hgt - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const o = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch += 1) {
        const i = o + ch;
        const blur = (src[i - 4] + src[i + 4] + src[i - w * 4] + src[i + w * 4] + src[i] * 4) / 8;
        d[i] = src[i] + (src[i] - blur) * 0.6;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

const toFile = (c, name) => new Promise((resolve) => c.toBlob((b) => resolve(b ? new File([b], name, { type: 'image/jpeg' }) : null), 'image/jpeg', 0.88));

/** Polished JPEG of a video frame, image or canvas. */
export function polishSource(src, name = `product-${Date.now()}.jpg`) {
  try { return toFile(enhance(squareOf(src)), name); } catch { return Promise.resolve(null); }
}

/** Polished JPEG of a chosen photo file (falls back to the original if it can't be read). */
export function polishFile(file) {
  return new Promise((resolve) => {
    if (!file || !/^image\//.test(file.type)) return resolve(file);
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = async () => { const out = await polishSource(img, (file.name || 'product').replace(/\.\w+$/, '') + '.jpg'); URL.revokeObjectURL(url); resolve(out || file); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
