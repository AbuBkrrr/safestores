import { describe, it, expect } from 'vitest';
import { raster, tsplJob, yplCrc, yplFrame, yplJob, yplStatus, printerLanguage } from '../../src/utils/labelPrinter.js';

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

describe('label printer (Y50 / YPL)', () => {
  it('CRC matches the printer captures', () => {
    expect(yplCrc(Uint8Array.from([0x05, 0x0b, 0x01, 0x00, 0x00]))).toBe(0x5c73542d);
    expect(yplCrc(Uint8Array.from([0x05, 0x39, 0x04, 0x01, 0x00, 0x13]))).toBe(0xfec2f091);
    expect(yplFrame('050b010000').length).toBe(14);
  });
  it('encodes rows as run lengths, with a vertical line as in the capture', () => {
    const w = 400; const data = new Uint8ClampedArray(w * 4).fill(255);
    for (let x = 198; x < 202; x++) data.fill(0, x * 4, x * 4 + 3);
    const job = yplJob({ width: w, height: 1, getContext: () => ({ getImageData: () => ({ data }) }) }, { w: 50, h: 30 });
    const hex = [...job].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex).toContain('187f45837f45');
  });
  it('reads the status byte from a reply and picks the language by name', () => {
    const reply = yplFrame(Uint8Array.from([0x05, 0x0b, 0x02, 0x04, 0x00, 0x03, 0x01, 0x00, 0x04]));
    expect(yplStatus(reply)).toBe(4);
    expect(printerLanguage({ lang: 'auto' }, 'Y50_21D4_BLE')).toBe('ypl');
    expect(printerLanguage({ lang: 'auto' }, 'Y812BT_1A2B')).toBe('tspl');
  });
});
