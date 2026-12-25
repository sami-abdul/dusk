import { READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import { hashReplyText } from '../collectors/t3.js';
import { holdsDraft, judgeDraft, type CheckedDraft, type DraftCheck, type LaterMessage } from '../collectors/thread-drafts.js';
import { asBegun, emptyEvidence, isTakenBack, noteRead, takenBackBy, time, type MessageMark, type ThreadEvidence } from './asks.js';
import type { Projection } from './types.js';

/** A try to send a note, as its record keeps it. */
export interface SentNote {
  messageId: string | null;
  replyId: string | null;
  messageHash: string;
  createdAt: string;
}

const wordsOf = ({ text, drafts }: MessageMark) => ({ text: text ?? '', drafts });

/** What is known of a thread: its messages, and those that went when a person went back in it. */
interface KnownThread {
  evidence: ThreadEvidence;
  takenBack: ReadonlySet<string>;
}

/**
 * A thread as T3's own connection just sent it. It answers what the history reader is asked before a note
 * about a draft goes out: does T3 wait for something else, is the note there already, does the draft still
 * stand. T3 leaves messages out of a long thread and does not say so. Those that this inbox saw before count
 * too, and a draft in a message that neither has still stands.
 */
export class ThreadRead {
  private readonly thread: KnownThread;
  private readonly marks: readonly MessageMark[];

  constructor(private readonly live: Projection, before?: KnownThread) {
    const evidence = { ...before?.evidence ?? emptyEvidence() };
    noteRead(evidence, live, Infinity);
    this.thread = { evidence, takenBack: new Set([...before?.takenBack ?? [], ...live.runs.flatMap(takenBackBy)]) };
    this.marks = asBegun(evidence.marks);
  }

  get title(): string {
    return this.live.thread?.title ?? '';
  }

  /** T3 waits for a choice or an approval of its own, and would take a note for the answer. */
  get waits(): boolean {
    return this.live.runtimeRequests.some((request) => request.status === 'pending');
  }

  /**
   * The note of an earlier try, or null. T3 names the message of each run also once it no longer sends it.
   * A note that went through the `t3` command has an ID of T3's own, so it is known by its words alone.
   */
  note({ messageId, replyId, messageHash, createdAt }: SentNote, words: string): { id: string; live: boolean; words: string } | null {
    const ours = (id: string | null | undefined) => Boolean(id) && (id === messageId || id === replyId);
    const found = this.marks.find((m) => ours(m.id)) ?? this.marks.find((m) => !m.agent && m.text !== null &&
      time(m.writtenAt) >= time(createdAt) && (m.text === words || hashReplyText(m.text) === messageHash));
    if (found) return { id: found.id, live: !isTakenBack(this.thread, found), words: found.text ?? words };
    const id = this.live.runs.find((run) => ours(run.userMessageId))?.userMessageId;
    return id ? { id, live: !this.thread.takenBack.has(id), words } : null;
  }

  /** What `t3DraftCheck` says of a draft. `own` are the messages this inbox sent. */
  check(draft: CheckedDraft & { createdAt: string }, own: readonly string[]): DraftCheck {
    if (!this.live.messages.length) return { verdict: 'unreadable' };
    const { sourceMessageId, createdAt } = draft;
    const stands = (m: Parameters<typeof isTakenBack>[1]) => !isTakenBack(this.thread, m);
    const at = sourceMessageId ? this.marks.findIndex((m) => m.id === sourceMessageId)
      : this.marks.findLastIndex((m) => m.draft && stands(m) && holdsDraft(wordsOf(m), draft));
    const source = this.marks[at];
    const later = source ? this.marks.slice(at + 1) : this.marks.filter((m) => time(m.writtenAt) > time(createdAt));
    const rows = later.flatMap((m, row): LaterMessage[] => {
      if (m.text === null || !stands(m)) return [];
      const as = (kind: LaterMessage['kind']) => ({ kind, id: m.id, ...wordsOf(m), at: m.writtenAt, row });
      if (!m.agent) return own.includes(m.id) ? [] : [as('user')];
      return [...(m.draft ? [as('draft')] : []), ...(m.closing?.state === 'DONE' ? [as('done')] : [])];
    });
    const { archivedAt, deletedAt } = this.live.thread ?? {};
    const live = stands(source ?? { id: sourceMessageId ?? '', runId: null, writtenAt: createdAt });
    // Earlier progress messages keep text: null in ThreadEvidence; read their live text from this projection when present,
    // and treat scrolled-out progress messages for draft_read_ as out of sight rather than empty.
    const liveSource = source && source.text === null
      ? this.live.messages.find((m) => m.id === source.id)
      : undefined;
    const sourceWords = !source
      ? null
      : source.text !== null
        ? wordsOf(source)
        : liveSource
          ? { text: liveSource.text, drafts: source.drafts }
          : draft.id?.startsWith(READ_DRAFT_PREFIX)
            ? null
            : wordsOf(source);
    return judgeDraft(draft, { words: sourceWords, live: live && !archivedAt && !deletedAt }, rows.reverse());
  }
}
