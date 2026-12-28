import type { ThreadMessage } from './question.js';

/** Return the order in which to spend the space in the question. The plan still sees the conversation in written order. */
export function messagesForAsk(thread: readonly ThreadMessage[], asked: number) {
  const newest = [...thread.keys()].reverse();
  const order = new Set([asked]);
  const ends = new Map<string, number>();
  const progress = new Set<number>();
  const replies = new Map<number, number>();
  let next: number | undefined;
  for (const index of newest) {
    const { by, runId } = thread[index];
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
  const finishes = newest.filter((i) => thread[i].by === 'agent' && !progress.has(i));
  for (const index of finishes.slice(0, 2)) order.add(index);

  // Tickets and pull numbers identify their subject even when they repeat. A name helps only when it is uncommon.
  const names = (text: string) => text.match(/\b[A-Za-z][\w]*-\d+\b|#\d+\b|(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{M}]{2,}/gu) ?? [];
  const keys = new Map(names(thread[asked].text).map((word) => [word, [] as number[]]));
  for (const i of newest) {
    if (i === asked || progress.has(i)) continue;
    for (const word of new Set(names(thread[i].text))) keys.get(word)?.push(i);
  }
  const references = new Set([...keys].flatMap(([name, rows]) => /\d/.test(name) || rows.length <= Math.max(3, thread.length / 20) ? rows : []));
  for (const before of [true, false]) {
    for (const index of newest) if ((index < asked) === before && references.has(index)) order.add(index);
  }
  for (const index of newest) if (!progress.has(index)) order.add(index);
  for (const index of progress) order.add(index);
  return { order, references };
}
