import type { WorkReview } from '../types.js';

/*
 * Agents can look at a pull request several times before a person does, and write into its text what came of it. The hooks of
 * the `wattson-t3` kit write a mark that counts the rounds, and a line for each one:
 *
 *     <!-- review-loop round=2 head=4f9165a… result=clean -->
 *     Round 1: 9 found (1 high, 5 medium, 3 low), 8 fixed, 1 not fixed. Reviewed `8fd77c4`.
 *     Round 2: clean. Reviewed `4f9165a`. 1 nitpick left as they are.
 */
const MARK = /<!--\s*review-loop\s+round=(\d{1,2})\b[^>]{0,200}-->/;
const ROUND = /^Round (\d{1,2}): (?:clean\b|(\d{1,3}) found\b[^\r\n]*?, (\d{1,3}) fixed\b)/gm;

/** How often agents looked, and what they found and repaired. Null for a text that does not say it in this way. */
export function readReviewRounds(text: string): WorkReview['rounds'] {
  const mark = MARK.exec(text);
  if (!mark) return null;
  // A round that was written down twice counts once.
  const rounds = new Map([...text.matchAll(ROUND)].map(([, number, found = '0', fixed = '0']) => [Number(number), { found: Number(found), fixed: Number(fixed) }]));
  const count = Math.max(Number(mark[1]), ...rounds.keys());
  if (count < 1) return null;
  const [found, fixed] = (['found', 'fixed'] as const).map((which) => [...rounds.values()].reduce((sum, one) => sum + one[which], 0));
  return { count, found, fixed: Math.min(fixed, found) };
}
