// Reading a supplier invoice photo: Tesseract OCR turns it into text, then the
// lines that look like "item … qty … unit price … amount" become stock lines.
// The store manager checks them before they go into stock.
const { execFile } = require('child_process');
const fs = require('fs');

const path = require('path');
const exec = (cmd, args, timeout = 90000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out)))));

// Two engines: the server's installed tools (ImageMagick + Tesseract), or, where they
// are not installed (the Windows app), the same steps in JavaScript that work offline.
let tools; // cached: { magick, tesseract }
async function installed() {
  if (tools) return tools;
  const has = (cmd) => exec(cmd, ['--version'], 10000).then(() => true, () => false);
  tools = process.env.DIIL_OCR_JS === '1' ? { magick: false, tesseract: false } : { magick: await has('convert'), tesseract: await has('tesseract') };
  return tools;
}

/**
 * Clean the photo like a scanner would: grey, shadows and paper colour flattened to white
 * (only the printing stays), straightened, background around the page trimmed.
 * Returns the clean PNG's path, or null if the photo could not be cleaned.
 */
async function clean(file) {
  const image = `${file}-clean.png`;
  if ((await installed()).magick) {
    try {
      await exec('convert', [file, '-auto-orient', '-resize', '2400x2400>', '-colorspace', 'Gray',
        '(', '+clone', '-blur', '0x25', ')', '-compose', 'Divide_Src', '-composite', '-compose', 'Over', // flat-field: shadows and paper colour → white
        '-contrast-stretch', '1%x0%', '-level', '0%,92%', // contrast follows the ink: faded / thermal print comes out dark '-background', 'white', '-deskew', '40%', '+repage', // straighten
        '-fuzz', '10%', '-trim', '+repage', '-bordercolor', 'white', '-border', '30', image], 60000); // cut the background around the page
      return image;
    } catch { /* try the JavaScript clean-up */ }
  }
  try { return require('./scanclean').cleanImage(file, image) ? image : null; } catch { return null; }
}

// ---- Tesseract in JavaScript (tesseract.js + the English data shipped with the app; no internet needed)
let jsWorker = null; let idle = null;
// Inside the Windows app the reader's files are unpacked next to app.asar (worker threads can't run from inside it).
const unpacked = (p) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
async function worker() {
  clearTimeout(idle); idle = setTimeout(() => { const w = jsWorker; jsWorker = null; w?.then((x) => x.terminate()).catch(() => {}); }, 120000);
  if (!jsWorker) {
    const { createWorker } = require('tesseract.js');
    const { DATA_DIR } = require('./db');
    const cachePath = path.join(DATA_DIR, '.ocr-cache'); fs.mkdirSync(cachePath, { recursive: true });
    jsWorker = createWorker('eng', 1, {
      workerPath: unpacked(require.resolve('tesseract.js/src/worker-script/node/index.js')),
      langPath: unpacked(path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int')),
      gzip: true, cachePath,
    });
    jsWorker.catch(() => { jsWorker = null; });
  }
  return jsWorker;
}
const failRead = () => Object.assign(new Error('The invoice could not be read. Take a clearer, flat photo.'), { status: 422 });

/** Text (and, if asked, a searchable PDF) of one image with one page layout. */
async function readOnce(file, psm, wantPdf) {
  if ((await installed()).tesseract) {
    let text;
    try { text = await exec('tesseract', [file, 'stdout', '--psm', psm, '-l', 'eng']); } catch { throw failRead(); }
    let pdf = null;
    if (wantPdf) {
      const base = `${file}-pdf`;
      try { await exec('tesseract', [file, base, '--psm', psm, '-l', 'eng', 'pdf']); pdf = fs.readFileSync(`${base}.pdf`); fs.rm(`${base}.pdf`, () => {}); } catch { /* text is enough */ }
    }
    return { text, pdf };
  }
  try {
    const w = await worker();
    await w.setParameters({ tessedit_pageseg_mode: psm });
    const r = await w.recognize(file, {}, { text: true, pdf: !!wantPdf });
    return { text: r.data.text || '', pdf: r.data.pdf ? Buffer.from(r.data.pdf) : null };
  } catch { throw failRead(); }
}
/** Text of the photo. Column layout first (best for invoice tables), then other layouts if no item lines were found. */
async function ocr(file, { pdf: wantPdf } = {}) {
  let best = null;
  for (const psm of ['4', '6', '11']) {
    const r = await readOnce(file, psm, wantPdf && psm === '4');
    if (!best) best = r; else best.text = best.text || r.text;
    if (parse(r.text).lines.length) return { text: r.text, pdf: best.pdf };
  }
  return best;
}

/** The whole scan: clean the photo into a scanner-like page, make a searchable PDF of it, read the invoice. */
async function scan(file) {
  const image = await clean(file);
  let text = ''; let pdf = null;
  try {
    if (image) { const r = await ocr(image, { pdf: true }).catch(() => null); if (r) ({ text, pdf } = r); }
    if (!image || !parse(text).lines.length) { // the clean-up lost something: read the original photo too
      const r = await ocr(file).catch((e) => { if (!text) throw e; return null; });
      if (r && (!text || parse(r.text).lines.length)) text = r.text;
    }
  } finally { if (image) fs.rm(image, () => {}); }
  return { text, pdf, ...parse(text) };
}

const NUM = /(?:₦|N|NGN)?\s?\d[\d,]*(?:\.\d{1,2})?/g;
const toNum = (s) => Number(String(s).replace(/[^\d.]/g, ''));
const SKIP = /\b(sub\s*-?total|total|vat|tax|discount|balance|amount\s+due|paid|change|thank|bank|account|phone|tel|date|invoice|receipt|cashier)\b/i;

/** Turn OCR text into { supplier, invoice_no, invoice_date, lines: [{ name, qty, unit_cost }] }. */
function parse(text) {
  const rows = text.split(/\r?\n/).map((l) => l.replace(/[|_]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out = { supplier: null, invoice_no: null, invoice_date: null, lines: [] };
  out.supplier = rows.find((l) => /[a-z]{3}/i.test(l) && !/invoice|receipt|date|tel|phone/i.test(l))?.slice(0, 120) || null;
  const inv = [...text.matchAll(/(?:invoice|inv|receipt|bill)[ \t]*(?:no\.?|number|num|#)?[ \t]*[:.#-]?[ \t]*([A-Z0-9][A-Z0-9/-]{2,20})/gi)].find((m) => /\d/.test(m[1]));
  if (inv) out.invoice_no = inv[1];
  const d = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
  if (d) { const y = d[3].length === 2 ? `20${d[3]}` : d[3]; out.invoice_date = `${y}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`; } // day/month/year, as in Nigeria
  const tot = rows.filter((l) => /\b(grand\s*total|total|amount\s+due)\b/i.test(l) && !/sub\s*-?total/i.test(l)).map((l) => [...l.matchAll(NUM)].map((m) => toNum(m[0])).filter((n) => n > 0).pop()).filter(Boolean).pop();
  if (tot) out.total = tot;
  for (const row of rows) {
    if (SKIP.test(row)) continue;
    const nums = [...row.matchAll(NUM)].map((m) => ({ v: toNum(m[0]), i: m.index }));
    if (nums.length < 2) continue;
    let hit = null;
    // qty × unit price = amount, among the last numbers on the line
    for (let a = nums.length - 1; a >= 2 && !hit; a -= 1) {
      for (let p = a - 1; p >= 1 && !hit; p -= 1) {
        for (let q = p - 1; q >= 0 && !hit; q -= 1) {
          const [Q, P, A] = [nums[q].v, nums[p].v, nums[a].v];
          if (Q > 0 && Q <= 10000 && P > 0 && A > 0 && Math.abs(Q * P - A) <= Math.max(1, A * 0.01)) hit = { q: nums[q], price: P };
        }
      }
    }
    // "2 x 3,500" or "2 @ 3500"
    if (!hit) { const m = row.match(/(\d+(?:\.\d+)?)\s*(?:x|@|×)\s*(?:₦|N)?\s?(\d[\d,]*(?:\.\d+)?)/i); if (m) hit = { q: { v: Number(m[1]), i: m.index }, price: toNum(m[2]) }; }
    if (!hit) continue;
    const name = row.slice(0, hit.q.i).replace(/^\s*\d{1,3}[.)]?\s+/, '').replace(/[^\w)\]]+$/, '').trim();
    if (name.length < 2 || !/[a-z]{2}/i.test(name)) continue;
    // A part number has digits and a dash or letters with 3+ digits; oil grades like 5W-30 are not part numbers.
    const pn = [...name.matchAll(/\b([A-Z0-9]{2,}-[A-Z0-9-]+|[A-Z]{1,4}\d{3,}[A-Z0-9]*)\b/gi)].map((m) => m[1]).find((x) => /\d{3}/.test(x) && !/^\d{1,2}W-\d{2}$/i.test(x));
    out.lines.push({ name: name.slice(0, 120), part_number: pn ? pn.toUpperCase() : '', qty: hit.q.v, unit_cost: hit.price });
  }
  return out;
}

/** Stop the JavaScript reader (it stays warm for 2 minutes after a scan). */
const close = async () => { clearTimeout(idle); const w = jsWorker; jsWorker = null; if (w) await (await w).terminate(); };

module.exports = { ocr, parse, clean, scan, close };
