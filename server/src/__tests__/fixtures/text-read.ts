/**
 * Runs `work` and counts the characters its patterns went through. Work that runs its patterns over
 * the same text again and again gives a high count on every computer, where a stopwatch would
 * measure how busy the computer is.
 *
 * `test`, `replace`, `match` and `split` with a pattern all call its `exec`, so counting there
 * counts them all. A pattern that goes back and forth inside one call counts as one pass.
 */
export function textRead<T>(work: () => T): { result: T; characters: number } {
  const exec = RegExp.prototype.exec;
  let characters = 0;
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = exec.call(this, text);
    characters += (match ? match.index + match[0].length : String(text).length) - from;
    return match;
  };
  try {
    return { result: work(), characters };
  } finally {
    RegExp.prototype.exec = exec;
  }
}
