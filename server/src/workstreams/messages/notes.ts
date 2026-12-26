import { namesNothing, type Signs } from './signs.js';
import { createHash } from 'node:crypto';
import type { Said, Talk } from './talks.js';

/** What a message can stand somewhere for, without its words. */
export interface Note extends Pick<Said, 'key' | 'at' | 'out' | 'answers'> {
  signs: Signs | null;
  /** Only a complete copy can stand in for an approved draft. */
  copy: string | null;
}

export interface NotedTalk extends Pick<Talk, 'id' | 'group' | 'subject'> {
  said: readonly Note[];
  draft: Draft | null;
}

/** Something that an agent or Dusk wrote for the person to send. */
export interface Draft {
  id: string;
  thread: string | null;
  link: string | null;
  at: number;
  copy: string;
}

const copyOf = (talk: Talk, said: Said) => createHash('sha256')
  .update(JSON.stringify([talk.group, talk.channel, said.who, said.text.trim()])).digest('hex');
const DAY = 86_400_000;
/** Drafts are sent within days. The clock of another computer can be a little behind. */
const SENT_WITHIN_MS = 14 * DAY;
const CLOCK_MS = 3_600_000;

const timeOf = (at: string) => Date.parse(at) || 0;
const some = (signs: Signs | null) => (signs && !namesNothing(signs) ? signs : null);

/** All stored conversations, by what the messages in them name. Their words stay in the database. */
export class Notes {
  private readonly talks = new Map<string, NotedTalk>();
  private readonly drafts = new Map<string, Set<Draft>>();

  get ids(): Iterable<string> {
    return this.talks.keys();
  }

  get(id: string): NotedTalk | undefined {
    return this.talks.get(id);
  }

  /** Takes a conversation as it is now, or that it is gone. `signsOf` reads a text, and `isKept` says whether a message is in the log. */
  take(id: string, talk: Talk | null, signsOf: (text: string) => Signs, isKept: (message: string) => boolean): void {
    const before = this.talks.get(id)?.draft;
    if (before) {
      const all = this.drafts.get(before.copy);
      all?.delete(before);
      if (!all?.size) this.drafts.delete(before.copy);
    }
    this.talks.delete(id);
    if (!talk) return;
    const subject = some(talk.subject);
    const said = talk.said.flatMap((one): Note[] => {
      const { key, at, out, answers, text } = one;
      const note = { key, at, out, answers, signs: some(signsOf(text)), copy: out && !talk.draft ? copyOf(talk, one) : null };
      return note.signs || note.copy || answers || subject || talk.draft || isKept(key) ? [note] : [];
    });
    if (!said.length) return;
    const draft = talk.draft && { id, thread: talk.draft.thread, link: talk.draft.link, at: timeOf(talk.draft.at), copy: copyOf(talk, talk.said[0]) };
    this.talks.set(id, { id, group: talk.group, subject, said, draft });
    if (draft) this.drafts.set(draft.copy, (this.drafts.get(draft.copy) ?? new Set()).add(draft));
  }

  draftOf({ copy, at }: Note, { draft }: NotedTalk): Draft | null {
    if (draft || !copy) return draft;
    const sent = timeOf(at);
    const matches = [...this.drafts.get(copy) ?? []].filter((one) => one.at < sent + CLOCK_MS && one.at > sent - SENT_WITHIN_MS);
    return matches.length === 1 ? matches[0] : null;
  }
}
