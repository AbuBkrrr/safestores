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
// Printers of the KNAON / FlashLabel Y50 family (Y50, Y50P, U8…) do not speak
// TSPL: they take "YPL" frames (see yplJob below). The language is picked from
// the printer's name, or set by hand in the settings.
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

const DEFAULTS = { how: '', address: '', name: '', lang: 'auto', w: 50, h: 30, gap: 'gap', density: 8, speed: 3 };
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
  c.width = Math.round(s.w) * DOTS; c.height = Math.round(s.h * DOTS);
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

// ---- YPL: KNAON / FlashLabel Y50, Y50P, U8 --------------------------------
// Ported from yplib (MIT License, Copyright (c) 2026 Shaun Lastra,
// https://github.com/slastra/yplib), which reverse-engineered and verified it on
// a Y50P over USB, classic Bluetooth and BLE:
//   frame  := 1a 01 <len:u16 LE> <payload> <crc32:u32 LE> a1
//   crc32  := reflected CRC-32, poly 0xEDB88320, init 0xCA896ADE, xorout 0xFFFFFFFF
//   raster := per row 0x18, then runs <colour:1 bit><count-1:7 bits>, row = width in dots
const YPL_NAME = /^(Y50|U8|YP11|A50|I-P-01)/i;
export const isYplPrinter = (name) => YPL_NAME.test(String(name || '').trim());
/** 'tspl' or 'ypl' for this printer (by its name unless set by hand). */
export function printerLanguage(s = labelSettings(), name = s.name) {
  if (s.lang === 'tspl' || s.lang === 'ypl') return s.lang;
  return isYplPrinter(name) ? 'ypl' : 'tspl';
}
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i += 1) { let c = i; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
export function yplCrc(bytes) { let r = 0xca896ade; for (let i = 0; i < bytes.length; i += 1) r = ((r >>> 8) ^ CRC[(r ^ bytes[i]) & 0xff]) >>> 0; return (r ^ 0xffffffff) >>> 0; }
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
export function yplFrame(payload) {
  const p = typeof payload === 'string' ? hex(payload) : payload; const n = p.length; const c = yplCrc(p);
  const out = new Uint8Array(n + 9); out.set([0x1a, 0x01, n & 0xff, (n >> 8) & 0xff]); out.set(p, 4);
  out.set([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, (c >>> 24) & 0xff, 0xa1], 4 + n);
  return out;
}
export const yplStatusRequest = () => yplFrame('050b010000');
/** One label as a YPL print session. The canvas must be exactly the label width (8 dots per mm). */
export function yplJob(canvas, s = labelSettings(), job = 8) {
  const wmm = Math.round(s.w); const w = wmm * 8; const ww = wmm.toString(16).padStart(2, '0');
  if (canvas.width !== w) throw new Error(`Label width must be whole millimetres (${wmm} mm = ${w} dots)`);
  const pre = ['0104010000', '0104010000', '01b7010000', '0107010000', '0102010000', ...Array(6).fill('050b010000'),
    '052001010000', '051101010008', '0519010000', '0536010000', '050b010000', `0541040200${ww}00`, `0538040200${ww}00`, '05400402000000'];
  const parts = pre.map(yplFrame);
  parts.push(yplFrame(new Uint8Array([0x05, 0x39, 0x04, 0x01, 0x00, job & 0xff])));
  const { width, height } = canvas; const px = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(0x18); let x = 0;
    const ink = (xx) => { const i = (y * width + xx) * 4; const a = px[i + 3] / 255; return ((0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * a + 255 * (1 - a)) < 160 ? 1 : 0; };
    while (x < width) { const c = ink(x); let n = 1; while (x + n < width && n < 128 && ink(x + n) === c) n += 1; rows.push((c << 7) | (n - 1)); x += n; }
  }
  parts.push(Uint8Array.from(rows));
  for (const t of ['0521010000', '0537010000', '051a010000', ...Array(10).fill('050b010000')]) parts.push(yplFrame(t));
  return concat(parts);
}
/** The status byte in a YPL reply (0 ready, 1 printing, 2 cover open, 4 no paper), or null. */
export function yplStatus(buf) {
  for (let i = 0; i + 9 <= buf.length; i += 1) {
    if (buf[i] !== 0x1a || buf[i + 1] !== 0x01) continue;
    const len = buf[i + 2] | (buf[i + 3] << 8); const end = i + 8 + len;
    if (end >= buf.length || buf[end] !== 0xa1) continue;
    const p = buf.slice(i + 4, i + 4 + len);
    const want = (buf[end - 4] | (buf[end - 3] << 8) | (buf[end - 2] << 16) | (buf[end - 1] << 24)) >>> 0;
    if (yplCrc(p) === want && p[0] === 0x05 && p[1] === 0x0b && p[2] === 0x02 && p.length >= 9) return p[8];
  }
  return null;
}
const statusText = (v) => ((v & 2) ? 'the printer cover is open' : (v & 4) ? 'the printer is out of labels' : (v & 0x10) ? 'the printer is too hot' : `printer status ${v}`);
/** Bytes for each label (one entry per label, copies included). */
export function labelJobs(canvases, s = labelSettings(), copies = 1, name = s.name) {
  const lang = printerLanguage(s, name);
  const each = canvases.flatMap((c) => Array(Math.max(1, copies | 0)).fill(c));
  return lang === 'ypl' ? each.map((c) => yplJob(c, s)) : canvases.map((c) => tsplJob([c], s, copies));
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

let ble = null; // { dev, ch, inbox }
async function bleConnect(ask) {
  if (ble && !ask && ble.dev.gatt.connected) return ble;
  let dev = null;
  if (!ask && ble?.dev) dev = ble.dev;
  if (!dev) dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE.map(([sv]) => sv) });
  const server = await dev.gatt.connect(); let ch = null; let svc = null;
  for (const [sv, c] of BLE) { try { svc = await server.getPrimaryService(sv); ch = await svc.getCharacteristic(c); break; } catch { ch = null; } } // eslint-disable-line no-await-in-loop
  if (!ch) throw new Error('This Bluetooth device has no printer service. Pick the label printer (its name may end in “LE” or “BLE”).');
  ble = { dev, ch, inbox: [] };
  try { // status replies (YPL printers answer on 2af0)
    const n = await svc.getCharacteristic('00002af0-0000-1000-8000-00805f9b34fb');
    await n.startNotifications();
    n.addEventListener('characteristicvaluechanged', (e) => { ble.inbox.push(...new Uint8Array(e.target.value.buffer)); if (ble.inbox.length > 4096) ble.inbox.splice(0, 2048); });
  } catch { /* no status channel: print without it */ }
  return ble;
}
async function bleWrite(b, bytes) {
  // Every write waits for the printer's acknowledgement, so no packet is lost (a lost one
  // shifts every following row of the label). Big pieces first; small ones if the link refuses.
  for (let i = 0; i < bytes.length;) {
    const n = b.chunk || 180;
    const chunk = bytes.slice(i, i + n);
    try {
      if (b.ch.properties?.write) await b.ch.writeValueWithResponse(chunk); // eslint-disable-line no-await-in-loop
      else { await b.ch.writeValueWithoutResponse(chunk); await new Promise((r) => setTimeout(r, 25)); } // eslint-disable-line no-await-in-loop
      i += chunk.length;
    } catch (e) {
      if (n <= 20) throw e;
      b.chunk = 20; // retry this piece smaller
    }
  }
}
async function bleWaitReady(b) {
  const t0 = Date.now();
  for (;;) {
    b.inbox = []; await bleWrite(b, yplStatusRequest()); // eslint-disable-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 500)); // eslint-disable-line no-await-in-loop
    const st = yplStatus(Uint8Array.from(b.inbox));
    if (st === null || st === 0 || st === 8) return; // silent printers just print
    if (st !== 1) throw new Error(`Not printed: ${statusText(st)}`);
    if (Date.now() - t0 > 15000) throw new Error('The printer stayed busy');
  }
}
async function sendBle(canvases, s, copies, ask) {
  const b = await bleConnect(ask);
  const name = b.dev.name || '';
  if (name && name !== s.name) saveLabelSettings({ name });
  const lang = printerLanguage(s, name);
  const jobs = labelJobs(canvases, s, copies, name);
  for (let i = 0; i < jobs.length; i += 1) {
    if (lang === 'ypl') await bleWaitReady(b); // eslint-disable-line no-await-in-loop
    await bleWrite(b, jobs[i]); // eslint-disable-line no-await-in-loop
    if (lang === 'ypl' && i + 1 < jobs.length) await new Promise((r) => setTimeout(r, 800)); // eslint-disable-line no-await-in-loop
  }
  return `Printed ${jobs.length} label${jobs.length === 1 ? '' : 's'} on ${name || 'the printer'}${lang === 'ypl' ? ' (Y50 mode)' : ''}`;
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
    const lang = printerLanguage(s);
    // One label per send: the app waits until the printer is ready before each one.
    await p.print({ address: s.address, pages: labelJobs(canvases, s, copies).map(b64), escStatus: lang === 'tspl' });
    return `Printed on ${s.name || 'the label printer'}${lang === 'ypl' ? ' (Y50 mode)' : ''}`;
  }
  if (s.how === 'serial') {
    if (!navigator.serial) throw new Error('This browser cannot reach Bluetooth printers: use Chrome or Edge, or the app');
    await sendSerial(concat(labelJobs(canvases, s, copies)), ask);
    return 'Printed';
  }
  if (s.how === 'ble') { if (!navigator.bluetooth) throw new Error('This browser has no Bluetooth: use Chrome, or the app'); return sendBle(canvases, s, copies, ask); }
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
