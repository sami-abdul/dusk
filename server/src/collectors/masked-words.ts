/** What a history reader shows in place of a long link, or of what looks like a secret. */
const MASK = /\[masked(?::[a-z0-9-]+)?\]/g;

export const maskCount = (text: string): number => text.match(MASK)?.length ?? 0;

/** Whether `whole` is what `masked` hides parts of. Every masked part stands for one piece without a space. */
function uncovers(masked: string, whole: string): boolean {
  const parts = masked.split(MASK);
  const [first, ...rest] = parts;
  const last = rest.pop();
  if (last === undefined || !whole.startsWith(first) || !whole.endsWith(last)) return false;
  let at = first.length;
  for (const part of rest) {
    // The first place a part fits is as good as any later one: the piece before it only gets longer.
    const next = whole.indexOf(part, at + 1);
    if (next < 0 || /\s/.test(whole.slice(at, next))) return false;
    at = next + part.length;
  }
  const hidden = whole.slice(at, whole.length - last.length);
  return at + last.length < whole.length && !/\s/.test(hidden);
}

/**
 * Whether two copies of a text have the same words. T3's own connection sends them whole and a history
 * reader masks parts, so one text can come in two forms.
 */
export function sameWords(a: string, b: string): boolean {
  const [x, y] = [a, b].map((text) => text.trim().replace(/\s+/g, ' '));
  return x === y || uncovers(x, y) || uncovers(y, x);
}
