import { onTestFinished } from 'vitest';

const exec = RegExp.prototype.exec;

/**
 * Runs `work` and counts the characters its patterns went through. Work that runs its patterns over
 * the same text again and again gives a high count on every computer, where a stopwatch would
 * measure how busy the computer is.
 *
 * `test`, `replace`, `match` and `split` with a pattern all call its `exec`, so counting there
 * counts them all. Three things it does not see: a pattern that goes back and forth inside one call
 * counts as one pass, one tied to the start that fails after a long run, such as `^[^]*x`, counts as
 * one character, and work without a pattern, such as `includes` or a loop, counts as nothing.
 *
 * Give its tests a file of their own. Node runs `replace` and `split` many times slower once `exec`
 * has been replaced, and putting `exec` back does not undo that. The runner gives each file a
 * process of its own, so other files are not slowed.
 */
export function textRead<T>(work: () => T): { result: T; characters: number } {
  const count = countPatterns();
  try {
    const result = work();
    if (result instanceof Promise) throw new Error('textRead counts only work that is done when it returns');
    return { result, characters: count.characters };
  } finally {
    count.stop();
  }
}

/**
 * The same count for work that gives way to other work now and then. `mostAtOnce` is the most it went
 * through between two turns of the event loop, which is how long an open page can wait for an answer.
 * Whatever else runs patterns meanwhile is counted too. In a sync that is the stand-in history reader,
 * with a few thousand characters for each read.
 */
export async function textReadInTurns<T>(
  work: () => Promise<T>
): Promise<{ result: T; characters: number; mostAtOnce: number }> {
  // First, because it throws outside a test. A test that runs out of time leaves its work running, and
  // the count ends with the test all the same.
  onTestFinished(() => end());
  const count = countPatterns();
  let before = 0;
  let mostAtOnce = 0;
  let counting = true;
  const turn = () => {
    mostAtOnce = Math.max(mostAtOnce, count.characters - before);
    before = count.characters;
    if (counting) setImmediate(turn);
  };
  const end = () => {
    counting = false;
    count.stop();
  };
  setImmediate(turn);
  try {
    const result = await work();
    end();
    turn();
    return { result, characters: count.characters, mostAtOnce };
  } finally {
    end();
  }
}

/** Counts until `stop`, or until another count starts. */
function countPatterns() {
  const count = { characters: 0, stop: () => { if (RegExp.prototype.exec === counted) RegExp.prototype.exec = exec; } };
  const counted = function (this: RegExp, text: string) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = exec.call(this, text);
    if (match) count.characters += match.index + match[0].length - from;
    // A split tries its pattern at each character in turn, and one that can only match at the start
    // gives up there. Any other failure has gone through the rest of the text, which is nothing when
    // a replace has stepped past the end after an empty match.
    else count.characters += this.sticky || matchesOnlyAtStart(this) ? 1 : Math.max(0, String(text).length - from);
    return match;
  };
  RegExp.prototype.exec = counted;
  return count;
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
