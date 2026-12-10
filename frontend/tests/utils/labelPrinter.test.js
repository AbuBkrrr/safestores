import { describe, it, expect } from 'vitest';
import { raster, tsplJob } from '../../src/utils/labelPrinter.js';

// A fake 16×2 canvas: left half black, right half white.
const fake = () => {
  const w = 16; const h = 2; const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; const v = x < 8 ? 0 : 255; data.set([v, v, v, 255], i); }
  return { width: w, height: h, getContext: () => ({ getImageData: () => ({ data }) }) };
};

describe('label printer (TSPL)', () => {
  it('packs rows MSB first, set bit = white paper', () => {
    const r = raster(fake());
    expect(r.wb).toBe(2);
    expect([...r.data]).toEqual([0x00, 0xff, 0x00, 0xff]);
  });
  it('builds a TSPL job with size, gap, density, bitmap and print', () => {
    const bytes = tsplJob([fake()], { w: 40, h: 30, gap: 'gap', density: 9, speed: 3 }, 2);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toMatch(/^SIZE 40 mm,30 mm\r\nDIRECTION 1,0\r\n/);
    expect(text).toContain('GAP 3 mm,0 mm\r\nSET GAP ON\r\nSPEED 3.0\r\nDENSITY 9\r\nCLS\r\nBITMAP 0,0,2,2,1,');
    expect(text.endsWith('\r\nPRINT 1,2\r\n')).toBe(true);
    const at = text.indexOf('BITMAP 0,0,2,2,1,') + 'BITMAP 0,0,2,2,1,'.length;
    expect([...bytes.slice(at, at + 4)]).toEqual([0x00, 0xff, 0x00, 0xff]);
  });
});
