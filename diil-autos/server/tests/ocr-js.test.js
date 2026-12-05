// The Windows app has no ImageMagick or Tesseract: the JavaScript scanner cleans the photo,
// makes a searchable PDF and reads the invoice offline, with the same result.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-ocrjs-'));
process.env.DIIL_OCR_JS = '1';
const { scan, close } = require('../src/ocr');

test('JavaScript scanner: clean PDF + invoice lines', { timeout: 120000 }, async () => {
  const photo = path.join(process.env.DATA_DIR, 'invoice.jpg');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'supplier-invoice.jpg'), photo);
  const r = await scan(photo);
  assert.equal(r.invoice_no, 'KAP-20481');
  assert.deepEqual(r.lines.map((l) => l.qty), [8, 2, 6, 10, 12]);
  assert.equal(r.total, 269400);
  assert.equal(r.pdf.subarray(0, 5).toString(), '%PDF-');
  await close();
  await new Promise((ok) => setTimeout(ok, 200));
  assert.ok(!fs.existsSync(`${photo}-clean.png`)); // temporary files are removed
});
