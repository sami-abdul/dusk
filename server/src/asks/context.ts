import { isShown } from '../shown-text.js';
import type { ThreadMessage } from './question.js';

const COMMON = new Set(('that this with from have will your about when then been were what which they them there their would could should into over also only just '
  + 'more some than after before still need needs operator default wait nothing message messages confirm send done running today agent sent check checks goes').split(' '));

function subjects(text: string, wanted?: Set<string>) {
  const seen = new Map<string, number>();
  for (const match of text.matchAll(/[\p{L}\p{N}]{4,}|\d{2,}/gu)) {
    const word = match[0].toLowerCase();
    if (!seen.has(word) && !COMMON.has(word) && (!wanted || wanted.has(word))) seen.set(word, match.index);
  }
  return seen;
}

/** Return the order in which to spend the space in the question. The plan still sees the conversation in written order. */
export function messagesForAsk(thread: readonly ThreadMessage[], asked: number, asks: string[]) {
  const newest = [...thread.keys()].reverse();
  const order = new Set([asked]);
  const ends = new Map<string, number>();
  const progress = new Set<number>();
  const replies = new Map<number, number>();
  let next: number | undefined;
  for (const index of newest) {
    const { by, runId, id } = thread[index];
    if (isShown(id)) {
      if (index > asked) progress.add(index);
      continue;
    }
    if (by === 'agent') {
      if (runId && ends.has(runId)) progress.add(index);
      else {
        if (runId) ends.set(runId, index);
        next ??= index;
      }
    } else {
      const end = (runId && ends.get(runId)) || next;
      if (end !== undefined) replies.set(index, end);
      next = undefined;
    }
  }
  for (const index of newest) {
    if (index <= asked) break;
    if (thread[index].by !== 'person') continue;
    order.add(index);
    const end = replies.get(index);
    if (end !== undefined) order.add(end);
  }
  const wanted = new Set(subjects(asks.join('\n') || thread[asked].text).keys());
  const count = new Map<string, number>();
  const hits = new Map<number, Map<string, number>>();
  let length = 0;
  for (let i = asked + 1; i < thread.length; i++) {
    const { by, text } = thread[i];
    if (by !== 'other') length += text.length;
    if (by === 'person') continue;
    const own = subjects(text, wanted);
    if (!own.size) continue;
    hits.set(i, own);
    if (by === 'other') length += Math.min(80, text.length);
    for (const word of own.keys()) count.set(word, (count.get(word) ?? 0) + 1);
  }
  const focus = new Map<number, number>();
  const related = [...hits].map(([index, own]) => {
    let weight = 0, fewest = Infinity;
    for (const [word, at] of own) {
      const n = count.get(word)!;
      weight += 1 / n;
      if (n < fewest) { focus.set(index, at); fewest = n; }
    }
    return { index, weight };
  });
  for (const { index } of related.sort((a, b) => b.weight - a.weight || b.index - a.index)) order.add(index);
  for (const i of newest) if (i > asked && thread[i].by === 'agent' && !progress.has(i)) order.add(i);
  for (const i of newest) if (i > asked && thread[i].by === 'agent') order.add(i);
  for (const i of newest) if (i < asked && !progress.has(i)) order.add(i);
  for (const i of progress) if (i < asked) order.add(i);
  return { order, focus, length };
}
