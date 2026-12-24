import { namesNothing, type Signs } from './signs.js';
import { wordsOnly, type Said, type Talk } from './talks.js';

/** What a message can stand somewhere for, without its words. */
export interface Note extends Pick<Said, 'key' | 'at' | 'out' | 'answers'> {
  signs: Signs | null;
  /** How one of the person's begins, to find the draft that it was. */
  opening: string | null;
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
  /** What a message has to begin with to be this one. Null when that is too short to tell two apart. */
  start: string | null;
}

/**
 * A person often changes the end of a draft before they send it, and leaves out a last line. So the first letters and
 * digits count, that much of them. With fewer than the least of it, "Hi Theo, thanks for the update" would be a draft.
 */
const LIKE_THE_DRAFT = 0.6;
const LEAST_LETTERS = 40;
const MOST_LETTERS = 160;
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
    if (before?.start) this.drafts.get(before.start.slice(0, LEAST_LETTERS))?.delete(before);
    this.talks.delete(id);
    if (!talk) return;
    const subject = some(talk.subject);
    const said = talk.said.flatMap(({ key, at, out, answers, text }): Note[] => {
      const words = out && !talk.draft ? wordsOnly(text) : '';
      const note = { key, at, out, answers, signs: some(signsOf(text)), opening: words.length < LEAST_LETTERS ? null : words.slice(0, MOST_LETTERS) };
      return note.signs || note.opening || answers || subject || talk.draft || isKept(key) ? [note] : [];
    });
    const draft = talk.draft && draftOf(id, talk.draft);
    if (!said.length && !draft?.start) return;
    this.talks.set(id, { id, group: talk.group, subject, said, draft });
    if (!draft?.start) return;
    const start = draft.start.slice(0, LEAST_LETTERS);
    this.drafts.set(start, (this.drafts.get(start) ?? new Set()).add(draft));
  }

  /** The draft that a message of the person's was. Of two that begin alike it is the last one written before it. */
  draftOf({ opening, at }: Note, { draft }: NotedTalk): Draft | null {
    if (draft || !opening) return draft;
    const sent = timeOf(at);
    return [...this.drafts.get(opening.slice(0, LEAST_LETTERS)) ?? []]
      .filter((one) => opening.startsWith(one.start!) && one.at < sent + CLOCK_MS && one.at > sent - SENT_WITHIN_MS)
      .sort((a, b) => b.at - a.at)[0] ?? null;
  }
}

function draftOf(id: string, { thread, link, words, at }: NonNullable<Talk['draft']>): Draft {
  const start = words.length < LEAST_LETTERS ? null : words.slice(0, Math.min(MOST_LETTERS, Math.max(LEAST_LETTERS, Math.ceil(words.length * LIKE_THE_DRAFT))));
  return { id, thread, link, at: timeOf(at), start };
}
