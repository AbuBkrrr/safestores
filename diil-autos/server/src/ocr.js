// Reading a supplier invoice photo: Tesseract OCR turns it into text, then the
// lines that look like "item … qty … unit price … amount" become stock lines.
// The store manager checks them before they go into stock.
const { execFile } = require('child_process');
const fs = require('fs');

const exec = (cmd, args, timeout = 90000) => new Promise((resolve, reject) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out)))));

/**
 * Clean the photo like a scanner would: grey, shadows and paper colour flattened to white
 * (only the printing stays), straightened, background around the page trimmed.
 * Then make a clean, searchable PDF of it. Returns { image, pdf } (paths), or null when the
 * server has no ImageMagick (the original photo is read instead).
 */
async function clean(file) {
  const image = `${file}-clean.png`; const base = `${file}-clean`;
  try {
    await exec('convert', [file, '-auto-orient', '-resize', '2400x2400>', '-colorspace', 'Gray',
      '(', '+clone', '-blur', '0x25', ')', '-compose', 'Divide_Src', '-composite', '-compose', 'Over', // flat-field: shadows and paper colour → white
      '-level', '10%,90%', '-background', 'white', '-deskew', '40%', '+repage', // straighten
      '-fuzz', '10%', '-trim', '+repage', '-bordercolor', 'white', '-border', '30', image], 60000); // cut the background around the page
  } catch { return null; }
  let pdf = null;
  try { await exec('tesseract', [image, base, '--psm', '4', '-l', 'eng', 'pdf']); if (fs.existsSync(`${base}.pdf`)) pdf = `${base}.pdf`; } catch { /* the clean image is still used */ }
  return { image, pdf };
}

function run(file, psm) {
  return new Promise((resolve, reject) => {
    execFile('tesseract', [file, 'stdout', '--psm', psm, '-l', 'eng'], { timeout: 90000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return reject(Object.assign(new Error(err.code === 'ENOENT' ? 'Invoice reading is not installed on the server' : 'The invoice could not be read. Take a clearer, flat photo.'), { status: err.code === 'ENOENT' ? 503 : 422 }));
      resolve(String(out));
    });
  });
}
/** Text of the photo. Column layout first (best for invoice tables), then other layouts if no item lines were found. */
async function ocr(file) {
  let best = '';
  for (const psm of ['4', '6', '11']) {
    const text = await run(file, psm);
    if (parse(text).lines.length) return text;
    if (!best) best = text;
  }
  return best;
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

module.exports = { ocr, parse, clean };
