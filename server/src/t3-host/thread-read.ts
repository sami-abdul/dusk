import { hashReplyText } from '../collectors/t3.js';
import { holdsDraft, judgeDraft, type CheckedDraft, type DraftCheck, type LaterMessage } from '../collectors/thread-drafts.js';
import { inOrder, takenBackBy, time } from './asks.js';
import type { Message, Projection } from './types.js';

/** A try to send a note, as its record keeps it. */
export interface SentNote {
  messageId: string | null;
  replyId: string | null;
  messageHash: string;
  createdAt: string;
}

const writtenAt = (message: Message) => message.createdAt ?? message.updatedAt;

/**
 * A thread as T3's own connection just sent it. It answers what the history reader is asked before a note
 * about a draft goes out: does T3 wait for something else, is the note there already, does the draft still
 * stand. T3 sends the newest messages only, so an older draft can be out of sight without being gone.
 */
export class ThreadRead {
  private readonly messages: readonly Message[];
  /** From here on the read has every message. */
  private readonly from: number;
  private readonly takenBack: ReadonlySet<string>;

  constructor(private readonly live: Projection) {
    const { messages, from } = inOrder(live.messages);
    this.messages = messages;
    this.from = messages[from] ? time(writtenAt(messages[from])) : Infinity;
    this.takenBack = new Set(live.runs.flatMap(takenBackBy));
  }

  get title(): string {
    return this.live.thread?.title ?? '';
  }

  /** T3 waits for a choice or an approval of its own, and would take a note for the answer. */
  get waits(): boolean {
    return this.live.runtimeRequests.some((request) => request.status === 'pending');
  }

  private isOut({ id, runId }: Message): boolean {
    return this.takenBack.has(id) || Boolean(runId && this.takenBack.has(runId));
  }

  /**
   * The note of an earlier try, or null. T3 names the message of each run also once it no longer sends it.
   * A note that went through the `t3` command has an ID of T3's own, so it is known by its words alone.
   */
  note({ messageId, replyId, messageHash, createdAt }: SentNote, words: string): { id: string; live: boolean; words: string } | null {
    const ours = (id: string | null | undefined) => Boolean(id) && (id === messageId || id === replyId);
    const found = this.messages.find((m) => ours(m.id)) ?? this.messages.find((m) =>
      m.role === 'user' && time(writtenAt(m)) >= time(createdAt) && (m.text === words || hashReplyText(m.text) === messageHash));
    if (found) return { id: found.id, live: !this.isOut(found), words: found.text };
    const id = this.live.runs.find((run) => ours(run.userMessageId))?.userMessageId;
    return id ? { id, live: !this.takenBack.has(id), words } : null;
  }

  /** What `t3DraftCheck` says of a draft. `own` are the messages this inbox sent. */
  check(draft: CheckedDraft & { createdAt: string }, own: readonly string[]): DraftCheck {
    if (!this.messages.length) return { verdict: 'unreadable' };
    const { sourceMessageId } = draft;
    const at = sourceMessageId ? this.messages.findIndex((m) => m.id === sourceMessageId)
      : this.messages.findLastIndex((m) => m.role === 'assistant' && !this.isOut(m) && holdsDraft(m.text, draft));
    const source = this.messages[at];
    const written = time(draft.createdAt);
    if (!source && this.from < written) return { verdict: sourceMessageId ? 'refuse' : 'send' };

    // Out of sight, the draft is older than all that T3 sent.
    const later = source ? this.messages.slice(at + 1) : this.messages.filter((m) => time(writtenAt(m)) > written);
    const rows = later.flatMap((m, row): LaterMessage[] => {
      if (this.isOut(m)) return [];
      const as = (kind: LaterMessage['kind']) => ({ kind, id: m.id, text: m.text, at: writtenAt(m), row });
      if (m.role === 'user') return own.includes(m.id) ? [] : [as('user')];
      if (m.role !== 'assistant') return [];
      return [...(m.text.includes('**Draft for') ? [as('draft')] : []), ...(m.text.includes('DONE') ? [as('done')] : [])];
    });
    const { archivedAt, deletedAt } = this.live.thread ?? {};
    return judgeDraft(draft, { text: source?.text ?? null, live: !archivedAt && !deletedAt && !(source && this.isOut(source)) }, rows.reverse());
  }
}
