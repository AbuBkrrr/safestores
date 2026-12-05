import { useEffect, useMemo, useRef, useState } from 'react';

// Document finder: like a phone scanner app. It finds the four corners of the paper in the
// photo, lets you drag them onto the exact corners, then flattens the page (perspective
// correction) so only the paper is read — no table, hands or background.

const MAX_SIDE = 2400; // working size of the photo (enough detail for small print)

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo could not be opened')); };
    img.src = url;
  });
}
function toCanvas(img, max) {
  const k = Math.min(1, max / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const c = document.createElement('canvas');
  c.width = Math.round((img.naturalWidth || img.width) * k); c.height = Math.round((img.naturalHeight || img.height) * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** Otsu's threshold of grey values 0..255. */
function otsu(hist, n) {
  let sum = 0; for (let i = 0; i < 256; i += 1) sum += i * hist[i];
  let sumB = 0; let wB = 0; let best = 0; let t = 128;
  for (let i = 0; i < 256; i += 1) {
    wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sumB += i * hist[i]; const mB = sumB / wB; const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2; if (between > best) { best = between; t = i; }
  }
  return t;
}

/**
 * The paper's corners [tl, tr, br, bl] in the canvas' pixels. The paper is the largest light,
 * plain area; its corners are its extreme points. Falls back to a frame just inside the photo.
 */
export function findCorners(canvas) {
  const k = 400 / Math.max(canvas.width, canvas.height);
  const w = Math.max(1, Math.round(canvas.width * k)); const h = Math.max(1, Math.round(canvas.height * k));
  const s = document.createElement('canvas'); s.width = w; s.height = h;
  const ctx = s.getContext('2d'); ctx.filter = 'blur(2px)'; ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  // Paper: light and not coloured (low saturation). Shadows on the paper still count; wood, cloth, hands mostly not.
  const score = new Uint8Array(w * h); const hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i += 1) {
    const r = d[i * 4]; const g = d[i * 4 + 1]; const b = d[i * 4 + 2];
    const mx = Math.max(r, g, b); const mn = Math.min(r, g, b);
    const v = Math.max(0, Math.min(255, Math.round(mx - (mx - mn) * 1.5)));
    score[i] = v; hist[v] += 1;
  }
  const t = otsu(hist, w * h);
  const on = new Uint8Array(w * h); for (let i = 0; i < w * h; i += 1) on[i] = score[i] > t ? 1 : 0;
  // Close small gaps (printing on the paper) so the sheet is one piece.
  const grow = (src, r) => { const out = new Uint8Array(w * h); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { if (!src[y * w + x]) continue; for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy += 1) for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx += 1) out[yy * w + xx] = 1; } return out; };
  const shrink = (src, r) => { const inv = src.map((v) => 1 - v); return grow(inv, r).map((v) => 1 - v); };
  const m = shrink(grow(on, 3), 3);
  // Largest connected light area.
  const lab = new Int32Array(w * h); let bestId = 0; let bestN = 0; let id = 0; const stack = [];
  for (let p = 0; p < w * h; p += 1) {
    if (!m[p] || lab[p]) continue;
    id += 1; let n = 0; stack.push(p); lab[p] = id;
    while (stack.length) {
      const q = stack.pop(); n += 1; const x = q % w; const y = (q - x) / w;
      if (x > 0 && m[q - 1] && !lab[q - 1]) { lab[q - 1] = id; stack.push(q - 1); }
      if (x < w - 1 && m[q + 1] && !lab[q + 1]) { lab[q + 1] = id; stack.push(q + 1); }
      if (y > 0 && m[q - w] && !lab[q - w]) { lab[q - w] = id; stack.push(q - w); }
      if (y < h - 1 && m[q + w] && !lab[q + w]) { lab[q + w] = id; stack.push(q + w); }
    }
    if (n > bestN) { bestN = n; bestId = id; }
  }
  const inset = () => { const a = 0.06; return [[a, a], [1 - a, a], [1 - a, 1 - a], [a, 1 - a]].map(([x, y]) => ({ x: x * canvas.width, y: y * canvas.height })); };
  if (bestN < w * h * 0.08 || bestN > w * h * 0.97) return inset();
  let tl; let tr; let br; let bl;
  for (let p = 0; p < w * h; p += 1) {
    if (lab[p] !== bestId) continue;
    const x = p % w; const y = (p - x) / w;
    if (!tl || x + y < tl.x + tl.y) tl = { x, y };
    if (!br || x + y > br.x + br.y) br = { x, y };
    if (!tr || x - y > tr.x - tr.y) tr = { x, y };
    if (!bl || x - y < bl.x - bl.y) bl = { x, y };
  }
  return [tl, tr, br, bl].map((c) => ({ x: (c.x + 0.5) / k, y: (c.y + 0.5) / k }));
}

/** Homography that maps the output rectangle (W×H) onto the quad in the photo. */
function homography(W, H, q) {
  const src = [[0, 0], [W, 0], [W, H], [0, H]]; const A = []; const b = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = src[i]; const { x: u, y: v } = q[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c += 1) { // Gaussian elimination
    let p = c; for (let r = c + 1; r < 8; r += 1) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r += 1) { if (r === c) continue; const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k += 1) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  return b.map((v, i) => v / A[i][i]);
}

/** Flatten the paper inside the quad into a straight, square-on page. */
export function flatten(canvas, q) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let W = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2]))); let H = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
  const k = Math.min(1, MAX_SIDE / Math.max(W, H)); W = Math.max(10, Math.round(W * k)); H = Math.max(10, Math.round(H * k));
  const [a, b, c, d, e, f, g, h] = homography(W, H, q);
  const sw = canvas.width; const sh = canvas.height;
  const src = canvas.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const octx = out.getContext('2d'); const img = octx.createImageData(W, H); const o = img.data;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const z = g * x + h * y + 1; const u = (a * x + b * y + c) / z; const v = (d * x + e * y + f) / z;
      const x0 = Math.floor(u); const y0 = Math.floor(v); const i = (y * W + x) * 4;
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) { o[i] = o[i + 1] = o[i + 2] = 255; o[i + 3] = 255; continue; }
      const fx = u - x0; const fy = v - y0; const j = (y0 * sw + x0) * 4; const j2 = j + sw * 4;
      for (let ch = 0; ch < 3; ch += 1) {
        o[i + ch] = src[j + ch] * (1 - fx) * (1 - fy) + src[j + 4 + ch] * fx * (1 - fy) + src[j2 + ch] * (1 - fx) * fy + src[j2 + 4 + ch] * fx * fy;
      }
      o[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/**
 * Shows the photo with the paper's 4 corners found; drag any corner onto the real corner,
 * then “Use this page”. onDone(file) gets the flattened page as a JPEG.
 */
export default function DocScanner({ file, onDone, onCancel }) {
  const [cv, setCv] = useState(null); const [q, setQ] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const box = useRef(null); const drag = useRef(-1);
  useEffect(() => {
    let off = false;
    loadImage(file).then((img) => { if (off) return; const c = toCanvas(img, MAX_SIDE); setCv(c); setQ(findCorners(c)); }).catch((e) => setErr(e.message));
    return () => { off = true; };
  }, [file]);
  const preview = useMemo(() => cv && cv.toDataURL('image/jpeg', 0.7), [cv]);
  const at = (e) => { const r = box.current.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * cv.width, y: ((e.clientY - r.top) / r.height) * cv.height }; };
  const move = (e) => { if (drag.current < 0) return; e.preventDefault(); const p = at(e); p.x = Math.max(0, Math.min(cv.width, p.x)); p.y = Math.max(0, Math.min(cv.height, p.y)); setQ((old) => old.map((c, i) => (i === drag.current ? p : c))); };
  const use = (quad) => {
    setBusy(true);
    setTimeout(() => { // let the "working" message paint first
      const page = flatten(cv, quad);
      page.toBlob((b) => onDone(new File([b], (file.name || 'invoice').replace(/\.\w+$/, '') + '-page.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.92);
    }, 30);
  };
  const full = cv && [{ x: 0, y: 0 }, { x: cv.width, y: 0 }, { x: cv.width, y: cv.height }, { x: 0, y: cv.height }];
  return (<div className="modal" onPointerMove={move} onPointerUp={() => { drag.current = -1; }}>
    <div className="modal-box" style={{ maxWidth: 760 }}>
      <h2 style={{ marginTop: 0 }}>📄 Find the page</h2>
      {err && <div className="err">{err}</div>}
      {!cv && !err && <p className="muted">Looking for the paper…</p>}
      {cv && q && <>
        <p className="small muted" style={{ marginTop: 0 }}>Drag the 4 dots onto the corners of the paper. Only what is inside is read; the background is cut off and the page is straightened.</p>
        <div ref={box} style={{ position: 'relative', touchAction: 'none', userSelect: 'none', lineHeight: 0 }}>
          <img src={preview} alt="" style={{ width: '100%', maxHeight: '62vh', objectFit: 'contain', display: 'block' }} draggable={false} />
          <svg viewBox={`0 0 ${cv.width} ${cv.height}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
            <path d={`M0 0H${cv.width}V${cv.height}H0Z M${q.map((c) => `${c.x} ${c.y}`).join(' L')}Z`} fill="rgba(0,0,0,.45)" fillRule="evenodd" />
            <polygon points={q.map((c) => `${c.x},${c.y}`).join(' ')} fill="none" stroke="#22c55e" strokeWidth={Math.max(cv.width, cv.height) / 250} />
            {q.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={Math.max(cv.width, cv.height) / 45} fill="rgba(34,197,94,.35)" stroke="#fff" strokeWidth={Math.max(cv.width, cv.height) / 350}
              style={{ cursor: 'grab' }} onPointerDown={(e) => { e.preventDefault(); drag.current = i; }} />)}
          </svg>
        </div>
      </>}
      <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
        {busy && <span className="small muted">Straightening the page…</span>}
        {cv && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setQ(findCorners(cv))}>Find again</button>}
        {cv && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => use(full)}>Use whole photo</button>}
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        {cv && <button type="button" className="btn green" disabled={busy || !q} onClick={() => use(q)}>✔ Use this page</button>}
      </div>
    </div>
  </div>);
}
