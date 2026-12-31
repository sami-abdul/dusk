import type { DatabaseSync } from 'node:sqlite';
import { BROUGHT_NAMES } from '@dusk/shared/types';
import { holdsMost, loose, placeOf } from '../asks/words.js';
import type { LookEnd } from './look.js';
import type { Need } from './question.js';

/** How one look ended, by the item that it was for. */
export interface LookResult {
  threadId: string;
  askMessageId: string;
  need: Pick<Need, 'what' | 'to' | 'quote'>;
  /** The IDs of the places that were there to search. */
  places: string[];
  /** When it began. What is written after that can say more. */
  at: string;
  /** Something came since that can hold it. The result shows until another look has ended. */
  isOld: boolean;
  /** A restart can try a failed look again. */
  failed?: boolean;
  /** The IDs of the messages that can. The next look begins with them. */
  news?: string[];
  end: LookEnd;
}

type Row = { thread_id: string; ask_message_id: string; quote: string; result_json: string };
const nameOf = (threadId: string, askMessageId: string) => `${threadId}\n${askMessageId}`;

/** Whether both name the same item. A plan can point at a word more or less of the same sentence the next time. */
export function isSameNeed(a: LookResult['need'], b: LookResult['need']): boolean {
  if (BROUGHT_NAMES[a.what] !== BROUGHT_NAMES[b.what] || (a.to && b.to && loose(a.to).text !== loose(b.to).text)) return false;
  const [one, other] = [loose(a.quote).text, loose(b.quote).text];
  // Only whole words: WEB-6 is no part of WEB-63.
  if (one === other || placeOf(one, other) || placeOf(other, one)) return true;
  // Another word in place of one, such as WEB-64 for WEB-63, names another item.
  const [ones, others] = [one, other].map((text) => new Set(text.match(/[\p{L}\p{N}]+/gu) ?? []));
  const isPart = [...ones].every((word) => others.has(word)) || [...others].every((word) => ones.has(word));
  return isPart && holdsMost(a.quote, b.quote) && holdsMost(b.quote, a.quote);
}

type Sought = LookResult['need'] & Pick<Need, 'besides'>;
/** Whether a result is for this item. One with the very words of another item on the card is for that one. */
const isFor = ({ need }: LookResult, sought: Sought): boolean => isSameNeed(need, sought) && (need.quote === sought.quote || !sought.besides?.includes(need.quote));

/** What the looks found. No item is looked for twice while nothing new can hold it, also after a restart. */
export class LookResults {
  private readonly kept = new Map<string, LookResult[]>();

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS ask_looks (
      thread_id TEXT NOT NULL, ask_message_id TEXT NOT NULL, quote TEXT NOT NULL, looked_at TEXT NOT NULL, result_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, ask_message_id, quote)
    )`);
    for (const row of db.prepare('SELECT thread_id, ask_message_id, quote, result_json FROM ask_looks').all() as Row[]) {
      const name = nameOf(row.thread_id, row.ask_message_id);
      const result = JSON.parse(row.result_json) as LookResult;
      if (result.failed) result.isOld = true;
      this.kept.set(name, [...this.kept.get(name) ?? [], result]);
    }
  }

  of(threadId: string, askMessageId: string, need: Sought): LookResult | undefined {
    const all = (this.kept.get(nameOf(threadId, askMessageId)) ?? []).filter((one) => isFor(one, need));
    return all.find((one) => one.need.quote === need.quote) ?? all[0];
  }

  all(threadId: string, askMessageId: string): readonly LookResult[] {
    return this.kept.get(nameOf(threadId, askMessageId)) ?? [];
  }

  put(result: LookResult, besides: readonly string[] = []): void {
    const { threadId, askMessageId, need, at } = result;
    const name = nameOf(threadId, askMessageId);
    const before = this.kept.get(name) ?? [];
    const others = before.filter((one) => !isFor(one, { ...need, besides }));
    for (const one of before) if (!others.includes(one)) this.db.prepare('DELETE FROM ask_looks WHERE thread_id = ? AND ask_message_id = ? AND quote = ?').run(threadId, askMessageId, one.need.quote);
    this.db.prepare('INSERT OR REPLACE INTO ask_looks VALUES (?, ?, ?, ?, ?)').run(threadId, askMessageId, need.quote, at, JSON.stringify(result));
    this.kept.set(name, [...others, result]);
  }

  /** Messages came that can hold what this result is about. It stays until another look has ended, and so do the ones of other items. */
  outdate(result: LookResult, news: readonly string[]): void {
    const { threadId, askMessageId, need: { quote } } = result;
    Object.assign(result, { isOld: true, news: [...new Set([...result.news ?? [], ...news])] });
    this.db.prepare('UPDATE ask_looks SET result_json = ? WHERE thread_id = ? AND ask_message_id = ? AND quote = ?').run(JSON.stringify(result), threadId, askMessageId, quote);
  }

  clear(): void {
    this.db.exec('DELETE FROM ask_looks');
    this.kept.clear();
  }

  /** Forgets every thread whose name begins with this. */
  forgetThreads(prefix: string): void {
    this.db.prepare('DELETE FROM ask_looks WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix);
    for (const [name, [first]] of this.kept) if (first.threadId.startsWith(prefix)) this.kept.delete(name);
  }

  prune(days: number): void {
    const gone = this.db.prepare(`DELETE FROM ask_looks WHERE looked_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = ask_looks.thread_id AND cards.ask_message_id = ask_looks.ask_message_id AND cards.status IN ('open', 'snoozed'))
      RETURNING thread_id, ask_message_id`).all(new Date(Date.now() - days * 86_400_000).toISOString()) as Pick<Row, 'thread_id' | 'ask_message_id'>[];
    for (const row of gone) this.kept.delete(nameOf(row.thread_id, row.ask_message_id));
  }
}
