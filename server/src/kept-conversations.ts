/** An answer older than this is read again, whatever T3 says. */
const KEPT_MS = 30_000;
/** More than the conversations a person has open at once, on all devices. */
const MOST = 8;
/** How many threads it knows that pages asked for. A page that shows a quiet conversation does not ask again. */
const MOST_ASKED = 50;

/** What is known of a thread at one moment. While either stays the same, so does its conversation. */
export interface ThreadState {
  /** The signature of T3's files, once T3 wrote nothing for a while. */
  files: string | null;
  /** What T3 last said of the thread, by a name that is another one after every news. */
  news: string | null;
}

/**
 * The conversations that pages have open. Reading one starts T3's history reader, and a page asks every few
 * seconds while an agent works. So an answer is given again while T3 wrote nothing, or said nothing of the thread.
 */
export class KeptConversations<T extends object, Refusal extends string> {
  private readonly kept = new Map<string, ThreadState & { readAt: number; answer: T }>();
  /** The threads pages asked for, the last one last, and whether a read brought less than a page asked for. */
  private readonly asked = new Map<string, boolean>();

  constructor(private readonly stateOf: (threadId: string) => ThreadState) {}

  /**
   * What a page asks of a thread, told apart by `which`. A word in place of an answer says why there is none.
   * It is not kept, nor is an answer of which `read` says that a part is missing.
   */
  async get(threadId: string, which: string, read: (missing: () => void) => Promise<T | Refusal>): Promise<T | Refusal> {
    const key = `${threadId} ${which}`;
    // Taken before the read, so what changes during it counts as a change since.
    const { files, news } = this.stateOf(threadId);
    const readAt = performance.now();
    const short = this.asked.get(threadId) ?? false;
    this.asked.delete(threadId);
    this.asked.set(threadId, short);
    if (this.asked.size > MOST_ASKED) this.asked.delete(this.asked.keys().next().value!);
    const last = this.kept.get(key);
    if (last && readAt - last.readAt < KEPT_MS && ((news !== null && news === last.news) || (files !== null && files === last.files))) {
      return last.answer;
    }
    // A page never gets older words again than those that come now.
    this.kept.delete(key);
    let whole = true;
    const answer = await read(() => { whole = false; });
    if (typeof answer !== 'object' || !whole) {
      if (this.asked.has(threadId)) this.asked.set(threadId, true);
    } else if (news !== null || files !== null) {
      this.kept.delete(key);
      this.kept.set(key, { files, news, readAt, answer });
      if (this.kept.size > MOST) this.kept.delete(this.kept.keys().next().value!);
    }
    return answer;
  }

  /**
   * The open conversations that may be other ones since T3 wrote something, so that pages ask again: those T3 says
   * nothing of, and once more each that a read brought only a part of.
   */
  doubtful(newsOf: (threadId: string) => string | null): string[] {
    return [...this.asked].flatMap(([threadId, short]) => {
      if (!short && newsOf(threadId) !== null) return [];
      this.asked.set(threadId, false);
      return threadId;
    });
  }
}
