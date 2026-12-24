import { expect } from 'vitest';

/**
 * Reads a drawn QR code back, as a camera does: format bits, codewords, Reed-Solomon check and the
 * text. `rows` holds one string per row, `1` for a dark square. For the sizes the tests use.
 */
export function readQr(rows: readonly string[]): { text: string; mask: number; errorCorrection: string } {
  const size = rows.length;
  const version = (size - 17) / 4;
  const dark = (x: number, y: number) => rows[y][x] === '1';
  // Format bits around the top-left finder, least significant first, then the BCH check.
  const formatBit = (i: number) =>
    i <= 5 ? dark(8, i) : i === 6 ? dark(8, 7) : i === 7 ? dark(8, 8) : i === 8 ? dark(7, 8) : dark(14 - i, 8);
  let format = 0;
  for (let i = 0; i < 15; i++) if (formatBit(i)) format |= 1 << i;
  const raw = format ^ 0x5412;
  let rem = raw >> 10;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  expect(((raw >> 10) << 10) | (rem & 0x3ff)).toBe(raw);
  const eccBits = raw >> 13;
  const mask = (raw >> 10) & 7;
  const errorCorrection = ({ 1: 'L', 0: 'M', 3: 'Q', 2: 'H' } as Record<number, string>)[eccBits];

  const align = version === 1 ? [] : [6, 4 * version + 10];
  const isFunction = (x: number, y: number) => {
    if (x === 6 || y === 6) return true;
    if ((x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8)) return true;
    for (const ay of align)
      for (const ax of align) {
        if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
        if (Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2) return true;
      }
    return false;
  };
  const masks = [
    (x: number, y: number) => (x + y) % 2 === 0,
    (_x: number, y: number) => y % 2 === 0,
    (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) {
      const y = upward ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (isFunction(x, y)) continue;
        bits.push(Number(dark(x, y) !== masks[mask](x, y)));
      }
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // [total codewords, blocks, ECC per block]
  const layout: Record<string, [number, number, number]> = {
    '1M': [26, 1, 10],
    '1H': [26, 1, 17],
    '4M': [100, 2, 18],
    '5M': [134, 2, 24],
    '6M': [172, 4, 16],
  };
  const [total, blocks, eccLen] = layout[`${version}${errorCorrection}`];
  const dataLen = total / blocks - eccLen;
  const dataBlocks = Array.from({ length: blocks }, (_, b) => Array.from({ length: dataLen }, (_, i) => codewords[i * blocks + b]));
  const eccBlocks = Array.from({ length: blocks }, (_, b) =>
    Array.from({ length: eccLen }, (_, i) => codewords[dataLen * blocks + i * blocks + b])
  );
  const exp: number[] = [];
  const log: number[] = new Array(256).fill(0);
  for (let i = 0, x = 1; i < 255; i++, x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : x << 1) {
    exp[i] = x;
    log[x] = i;
  }
  const mul = (a: number, b: number) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  for (let b = 0; b < blocks; b++) {
    const word = [...dataBlocks[b], ...eccBlocks[b]];
    for (let i = 0; i < eccLen; i++) {
      let syndrome = 0;
      for (const c of word) syndrome = mul(syndrome, exp[i]) ^ c;
      expect(syndrome).toBe(0);
    }
  }
  const data = dataBlocks.flat();
  const stream = data.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1));
  const read = (from: number, len: number) => parseInt(stream.slice(from, from + len).join(''), 2);
  expect(read(0, 4)).toBe(0b0100);
  const count = read(4, 8);
  const bytes = Uint8Array.from({ length: count }, (_, i) => read(12 + i * 8, 8));
  return { text: new TextDecoder().decode(bytes), mask, errorCorrection };
}
