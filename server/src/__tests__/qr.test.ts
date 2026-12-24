import { describe, expect, it } from 'vitest';
import { encodeQr, qrRows } from '../access/qr.js';
import { readQr } from './qr-reader.js';

describe('QR encoder', () => {
  it('produces standard symbols that decode back to the text', () => {
    for (const [text, ecc] of [
      ['A', 'M'],
      ['Dusk', 'H'],
      ['AAAAAAAAAAAAAA', 'M'],
    ] as const) {
      const matrix = encodeQr(text, { errorCorrection: ecc });
      expect(matrix.version).toBe(1);
      expect(readQr(qrRows(matrix))).toEqual({ text, mask: matrix.mask, errorCorrection: ecc });
    }
    // A link with a code, for a short address and for a long one.
    for (const [address, version] of [['https://laptop.example.ts.net', 5], ['https://workshop.example-name.ts.net:8443', 6]] as const) {
      const link = `${address}/#code=${'A'.repeat(43)}`;
      const matrix = encodeQr(link, { errorCorrection: 'M' });
      expect(matrix).toMatchObject({ version, size: 17 + 4 * version });
      expect(readQr(qrRows(matrix)).text).toBe(link);
    }
    // Every forced mask still decodes.
    for (let mask = 0; mask < 8; mask++) {
      expect(readQr(qrRows(encodeQr('Dusk', { errorCorrection: 'H', mask })))).toEqual({ text: 'Dusk', mask, errorCorrection: 'H' });
    }
  });

  it('draws the finder patterns and grows with the payload', () => {
    const rows = qrRows(encodeQr('x'.repeat(300), { errorCorrection: 'M' }));
    const size = rows.length;
    const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
    for (let i = 0; i < 7; i++) {
      expect(rows[i].slice(0, 7)).toBe(finder[i]);
      expect(rows[i].slice(size - 7)).toBe(finder[i]);
      expect(rows[size - 7 + i].slice(0, 7)).toBe(finder[i]);
    }
    expect(() => encodeQr('x'.repeat(3000))).toThrow(RangeError);
  });
});
