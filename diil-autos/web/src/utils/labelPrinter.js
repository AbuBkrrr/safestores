// ------------------------------------------------------------
// Bluetooth label printers (FlashLabel and other TSPL label printers:
// Y810BT, Y812BT, A318BT, Q318BT, …) without the vendor's app.
//
// These printers take plain TSPL text commands over classic Bluetooth
// (serial port profile, SPP): SIZE / GAP / DENSITY / CLS, then the label
// as a 1-bit picture (BITMAP), then PRINT. Each label is drawn on a canvas
// at 8 dots per mm (203 dpi) and sent as that picture, so any layout,
// QR code or barcode prints exactly as drawn.
//
// How the bytes get to the printer:
//   • app      — the Android app (built-in Bluetooth, no other app needed)
//   • serial   — Windows app / Chrome / Edge on a computer: the paired
//                printer shows up as a Bluetooth COM port
//   • ble      — Chrome on Android/computer, the printer's "…LE" twin
//   • system   — the normal print dialog (e.g. FlashLabel's Windows driver)
// The same file is used by SAFE Stores and DiiL Autos.
// ------------------------------------------------------------

const KEY = 'label_printer_v1';
const DOTS = 8; // per mm (200 dpi)
const SPP = '00001101-0000-1000-8000-00805f9b34fb';
// GATT service/characteristic pairs used by BLE label & receipt printers.
const BLE = [
  ['0000ff00-0000-1000-8000-00805f9b34fb', '0000ff02-0000-1000-8000-00805f9b34fb'],
  ['000018f0-0000-1000-8000-00805f9b34fb', '00002af1-0000-1000-8000-00805f9b34fb'],
  ['49535343-fe7d-4ae5-8fa9-9fafd205e455', '49535343-8841-43f4-a8d4-ecbe34729bb3'],
  ['e7810a71-73ae-499d-8c15-faa9aef0c3f2', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
];

const native = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.LabelPrinter) || null;

/** What this device can use. */
export function labelSupport() {
  const n = typeof navigator !== 'undefined' ? navigator : {};
  return { app: !!native(), serial: !!n.serial, ble: !!n.bluetooth, system: true };
}

const DEFAULTS = { how: '', address: '', name: '', w: 50, h: 30, gap: 'gap', density: 8, speed: 3 };
export function labelSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* storage blocked */ }
  const out = { ...DEFAULTS, ...s };
  if (!out.how) { const c = labelSupport(); out.how = c.app ? 'app' : c.serial ? 'serial' : 'system'; }
  return out;
}
export function saveLabelSettings(patch) {
  const s = { ...labelSettings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
  return s;
}

/** A white canvas the size of one label, in printer dots. Draw on it, then print it. */
export function labelCanvas(s = labelSettings()) {
  const c = document.createElement('canvas');
  c.width = Math.round(s.w * DOTS); c.height = Math.round(s.h * DOTS);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  return c;
}

/** Writes text that shrinks to fit `maxW` (and is cut with … if still too long). Returns the line height used. */
export function fitText(g, text, x, y, maxW, size, { bold = false, min = 14, align = 'left' } = {}) {
  let t = String(text ?? ''); let px = size;
  const font = () => { g.font = `${bold ? '700 ' : ''}${px}px Arial, Helvetica, sans-serif`; };
  font();
  while (px > min && g.measureText(t).width > maxW) { px -= 1; font(); }
  while (t.length > 1 && g.measureText(t).width > maxW) t = `${t.slice(0, -2)}…`;
  g.textBaseline = 'top'; g.textAlign = align; g.fillStyle = '#000';
  g.fillText(t, x, y);
  g.textAlign = 'left';
  return Math.round(px * 1.15);
}

const enc = (s) => new TextEncoder().encode(s);
function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0); const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Canvas → 1-bit rows, most significant bit first; bit set = white paper, clear = burn (TSPL BITMAP). */
export function raster(canvas, threshold = 160) {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const wb = Math.ceil(w / 8); const out = new Uint8Array(wb * h).fill(0xff);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const a = px[i + 3] / 255;
      const lum = (0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) * a + 255 * (1 - a);
      if (lum < threshold) out[y * wb + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return { wb, h, data: out };
}

/** The TSPL job for one or more labels (each canvas = one label). */
export function tsplJob(canvases, s = labelSettings(), copies = 1) {
  const gap = s.gap === 'none' ? 'GAP 0 mm,0 mm' : s.gap === 'mark' ? 'BLINE 3 mm,0 mm' : 'GAP 3 mm,0 mm';
  const speed = Math.min(6, Math.max(1, Math.round(Number(s.speed || 3) * 2) / 2)).toFixed(1);
  const density = Math.min(15, Math.max(1, Math.round(Number(s.density || 8))));
  const head = [`SIZE ${s.w} mm,${s.h} mm`, 'DIRECTION 1,0', 'REFERENCE 0,0', gap, `SET GAP ${s.gap === 'none' ? 'OFF' : 'ON'}`, `SPEED ${speed}`, `DENSITY ${density}`].join('\r\n');
  const parts = [];
  for (const c of canvases) {
    const r = raster(c);
    parts.push(enc(`${head}\r\nCLS\r\nBITMAP 0,0,${r.wb},${r.h},1,`), r.data, enc(`\r\nPRINT 1,${Math.max(1, copies | 0)}\r\n`));
  }
  return concat(parts);
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** Printers the Android app can see: paired ones at once, nearby ones after a short search. */
export async function findAppPrinters({ search = false } = {}) {
  const p = native(); if (!p) return [];
  const r = await (search ? p.discover({ seconds: 10 }) : p.paired());
  return (r.devices || []).filter((d) => d.address);
}

let serialPort = null;
async function sendSerial(bytes, ask) {
  if (!serialPort || ask) {
    const [known] = ask ? [] : await navigator.serial.getPorts();
    serialPort = known || await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP] }).catch(() => navigator.serial.requestPort());
  }
  await serialPort.open({ baudRate: 115200 }).catch((e) => { if (!/already open/i.test(e.message)) throw e; });
  const w = serialPort.writable.getWriter();
  try { for (let i = 0; i < bytes.length; i += 3000) await w.write(bytes.subarray(i, i + 3000)); } // eslint-disable-line no-await-in-loop
  finally { w.releaseLock(); await new Promise((r) => setTimeout(r, 300)); await serialPort.close().catch(() => {}); }
}

let bleChar = null;
async function sendBle(bytes, ask) {
  if (!bleChar || ask || !bleChar.service.device.gatt.connected) {
    const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE.map(([sv]) => sv) });
    const server = await dev.gatt.connect(); bleChar = null;
    for (const [sv, ch] of BLE) { try { bleChar = await (await server.getPrimaryService(sv)).getCharacteristic(ch); break; } catch { /* next */ } } // eslint-disable-line no-await-in-loop
    if (!bleChar) throw new Error('This Bluetooth device has no printer service. Pick the printer whose name ends in “LE”, or use the app.');
  }
  for (let i = 0; i < bytes.length; i += 180) {
    const chunk = bytes.slice(i, i + 180);
    await bleChar.writeValueWithoutResponse(chunk).catch(() => bleChar.writeValue(chunk)); // eslint-disable-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 8)); // eslint-disable-line no-await-in-loop
  }
}

/** Opens the labels in the normal print dialog, one label per page of the label's size. */
function sendSystem(canvases, s) {
  const w = window.open('', '_blank');
  if (!w) throw new Error('Allow pop-ups to print');
  const imgs = canvases.map((c) => `<img src="${c.toDataURL('image/png')}">`).join('');
  w.document.write(`<!doctype html><title>Labels</title><style>@page{size:${s.w}mm ${s.h}mm;margin:0}html,body{margin:0}img{display:block;width:${s.w}mm;height:${s.h}mm;page-break-after:always}</style>${imgs}<script>onload=()=>{print();setTimeout(()=>close(),500)}<\/script>`);
  w.document.close();
}

/**
 * Print labels. `canvases` from labelCanvas(). `ask` lets the person choose the printer again.
 * Returns a short message for the screen.
 */
export async function printLabels(canvases, { ask = false, copies = 1 } = {}) {
  const s = labelSettings();
  if (!canvases.length) return 'Nothing to print';
  if (s.how === 'system') { sendSystem(canvases.flatMap((c) => Array(copies).fill(c)), s); return 'Sent to the print dialog'; }
  if (s.how === 'app') {
    const p = native(); if (!p) throw new Error('Bluetooth printing needs the Android app on this phone');
    if (!s.address) throw new Error('Choose the label printer first (Label printer settings)');
    // One label per send: the app checks the printer is ready before each one.
    await p.print({ address: s.address, pages: canvases.map((c) => b64(tsplJob([c], s, copies))) });
    return `Printed on ${s.name || 'the label printer'}`;
  }
  const bytes = tsplJob(canvases, s, copies);
  if (s.how === 'serial') { if (!navigator.serial) throw new Error('This browser cannot reach Bluetooth printers: use Chrome or Edge, or the app'); await sendSerial(bytes, ask); return 'Printed'; }
  if (s.how === 'ble') { if (!navigator.bluetooth) throw new Error('This browser has no Bluetooth: use Chrome, or the app'); await sendBle(bytes, ask); return 'Printed'; }
  throw new Error('Choose how to reach the label printer');
}

/** A 1-label test page. */
export function testLabel(s = labelSettings()) {
  const c = labelCanvas(s); const g = c.getContext('2d');
  g.lineWidth = 4; g.strokeRect(6, 6, c.width - 12, c.height - 12);
  const lh = fitText(g, 'Label printer OK', 20, 20, c.width - 40, 40, { bold: true });
  fitText(g, `${s.w} × ${s.h} mm · density ${s.density}`, 20, 26 + lh, c.width - 40, 26);
  return c;
}
