/** An answer older than this is read again, whatever T3 says. */
const KEPT_MS = 30_000;
/** More than the conversations a person has open at once, on all devices. */
const MOST = 8;

/** What is known of a thread at one moment. While either stays the same, so does its conversation. */
export interface ThreadState {
  /** The signature of T3's files, once T3 wrote nothing for a while. */
  files: string | null;
  /** What T3 last said of the thread, as a number. */
  news: number | null;
}

/**
 * The conversations that pages have open. Reading one starts T3's history reader, and a page asks every few
 * seconds while an agent works. So an answer is given again while T3 wrote nothing, or said nothing of the thread.
 */
export class KeptConversations<T extends object> {
  private readonly kept = new Map<string, ThreadState & { readAt: number; answer: T }>();

  constructor(private readonly stateOf: (threadId: string) => ThreadState) {}

  /** What a page asks of a thread, told apart by `which`. A word in place of an answer says why there is none, and is not kept. */
  async get<Refusal extends string>(threadId: string, which: string, read: () => Promise<T | Refusal>): Promise<T | Refusal> {
    const key = `${threadId} ${which}`;
    // Taken before the read, so what changes during it counts as a change since.
    const { files, news } = this.stateOf(threadId);
    const readAt = performance.now();
    const last = this.kept.get(key);
    if (last && readAt - last.readAt < KEPT_MS && ((news !== null && news === last.news) || (files !== null && files === last.files))) {
      return last.answer;
    }
    const answer = await read();
    if (typeof answer === 'object' && (news !== null || files !== null)) {
      this.kept.delete(key);
      this.kept.set(key, { files, news, readAt, answer });
      if (this.kept.size > MOST) this.kept.delete(this.kept.keys().next().value!);
    }
    return answer;
  }
}
