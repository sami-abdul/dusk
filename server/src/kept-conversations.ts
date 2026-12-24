/** An answer older than this is read again, whatever T3 says. */
const KEPT_MS = 30_000;
/** A read that takes longer than this hangs. A page that asks again, as a press on Retry does, gets a new one. */
const HANGS_MS = 10_000;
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
  private readonly kept = new Map<string, ThreadState & { readAt: number; done: boolean; answer: Promise<T | Refusal> }>();
  /**
   * The threads pages asked for, the last one last. `short`: a read brought less than a page asked for. `told`:
   * pages were told to ask again, and none has.
   */
  private readonly asked = new Map<string, 'answered' | 'short' | 'told'>();

  constructor(private readonly stateOf: (threadId: string) => ThreadState) {}

  /**
   * What a page asks of a thread, told apart by `which`. A word in place of an answer says why there is none.
   * It is not kept, nor is an answer of which `read` says that a part is missing.
   */
  get(threadId: string, which: string, read: (missing: () => void) => Promise<T | Refusal>): Promise<T | Refusal> {
    const key = `${threadId} ${which}`;
    // Taken before the read, so what changes during it counts as a change since.
    const { files, news } = this.stateOf(threadId);
    const readAt = performance.now();
    const short = this.asked.get(threadId) === 'short';
    this.asked.delete(threadId);
    this.asked.set(threadId, short ? 'short' : 'answered');
    if (this.asked.size > MOST_ASKED) this.asked.delete(this.asked.keys().next().value!);
    const last = this.kept.get(key);
    const unchanged = last && ((news !== null && news === last.news) || (files !== null && files === last.files));
    if (unchanged && readAt - last.readAt < (last.done ? KEPT_MS : HANGS_MS)) return last.answer;
    let whole = true;
    const answer = read(() => { whole = false; });
    // Kept at once, so pages that ask at the same moment share a read, and none gets older words again later.
    const mine = { files, news, readAt, done: false, answer };
    this.kept.delete(key);
    this.kept.set(key, mine);
    if (this.kept.size > MOST) this.kept.delete(this.kept.keys().next().value!);
    const ended = (good: boolean) => {
      mine.done = true;
      if (good) return;
      if (this.kept.get(key) === mine) this.kept.delete(key);
      if (this.asked.has(threadId)) this.asked.set(threadId, 'short');
    };
    void answer.then((result) => ended(whole && typeof result === 'object'), () => ended(false));
    return answer;
  }

  /**
   * The open conversations that may be other ones since T3 wrote something, so that pages ask again: those nobody
   * `knows` of, and once more each that a read brought only a part of. One that no page asked for since it was
   * named here is open nowhere any more.
   */
  doubtful(knows: (threadId: string) => boolean): string[] {
    return [...this.asked].flatMap(([threadId, state]) => {
      if (state === 'told') this.asked.delete(threadId);
      if (state === 'told' || (state === 'answered' && knows(threadId))) return [];
      this.asked.set(threadId, 'told');
      return threadId;
    });
  }
}
