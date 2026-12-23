/**
 * Runs `work` and counts the characters its patterns went through. Work that runs its patterns over
 * the same text again and again gives a high count on every computer, where a stopwatch would
 * measure how busy the computer is.
 *
 * `test`, `replace`, `match` and `split` with a pattern all call its `exec`, so counting there
 * counts them all. Two things it does not see: a pattern that goes back and forth inside one call
 * counts as one pass, and work without a pattern, such as `includes` or a loop, counts as nothing.
 */
export function textRead<T>(work: () => T): { result: T; characters: number } {
  const exec = RegExp.prototype.exec;
  let characters = 0;
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = exec.call(this, text);
    if (match) characters += match.index + match[0].length - from;
    // A split tries its pattern at each character in turn, and one that can only match at the start
    // gives up there. Any other failure has gone through the rest of the text.
    else characters += this.sticky || matchesOnlyAtStart(this) ? 1 : String(text).length - from;
    return match;
  };
  try {
    const result = work();
    if (result instanceof Promise) throw new Error('textRead counts only work that is done when it returns');
    return { result, characters };
  } finally {
    RegExp.prototype.exec = exec;
  }
}

const startOnly = new Map<string, boolean>();

function matchesOnlyAtStart({ source, multiline }: RegExp): boolean {
  if (multiline || source[0] !== '^') return false;
  if (!startOnly.has(source)) startOnly.set(source, hasOneBranch(source));
  return startOnly.get(source)!;
}

/** True for `^a(b|c)`, false for `^a|b`: an alternative outside every group can match anywhere. */
function hasOneBranch(source: string): boolean {
  let depth = 0;
  let inClass = false;
  for (let i = 1; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) return false;
  }
  return true;
}
