import crypto from 'node:crypto';
import { REMEMBERED_MAX } from '@dusk/shared';
import { cutText } from '../long-texts.js';
import { standsIn } from '../person-words.js';
import type { MaintenanceDoor, RememberedSentence } from '../types.js';
import type { Hand, Mark, Named, Outcome, Wanted } from './hand.js';
import type { Remembered } from './remembered.js';

export interface ItselfHandDeps {
  remembered: Remembered;
  /** Starts tidying now. Says why not, or null. */
  tidy: () => string | null;
  /** Looks for the person's workstreams again. */
  find: () => void;
  /** Recent activity. */
  note: (action: string, summary: string, detail: string | null) => void;
}

type Undo = { forget: string } | { remember: RememberedSentence };

const WHERE: MaintenanceDoor = { kind: 'settings', id: 'remembered' };
const nameOf = (text: string) => cutText(text, 120);

/** What the maintenance agent does with itself: it remembers what the person says about their work, and tidies when they ask. */
export class ItselfHand implements Hand {
  readonly can = {
    remember: `keeps a sentence about the person's work that holds from now on, such as what belongs to whom, what a name means, or how they want things sorted. "text" is that sentence exactly as the person wrote it, copied letter by letter and at most ${REMEMBERED_MAX} characters long. Do this when they tell you such a thing, also next to what else they ask for. Not for an order that is done once.`,
    forget: 'drops the sentences "ids" of "remembered".',
    tidy_now: 'has the app tidy at once: close what is over and bring the list up to date.',
    find_workstreams: 'has the app look for the person\'s workstreams again.',
  };

  constructor(private readonly deps: ItselfHandDeps) {}

  shows(mark: Mark): Record<string, unknown[]> {
    return {
      remembered: this.deps.remembered.all().map(({ id, text }) => ({ id: mark({ kind: 'sentence', id, name: nameOf(text) }), text })),
    };
  }

  more(): null {
    return null;
  }

  carryOut({ do: what, things, text, words }: Wanted): Outcome[] {
    const { remembered, tidy, find, note } = this.deps;
    if (what === 'tidy_now') {
      const why = tidy();
      if (!why) note('maintenance_tidy', 'You asked to tidy now', null);
      return [why ? { text: 'Not tidied', refused: why } : { text: 'Tidying now', kept: 'Each card that it closes can be brought back.' }];
    }
    if (what === 'find_workstreams') {
      find();
      note('maintenance_find', 'You asked to look for your workstreams again', null);
      return [{ text: 'Looking for your workstreams again', kept: 'What you changed yourself stays as it is.' }];
    }
    if (what === 'remember') {
      if (!standsIn(text, words)) return [{ text: 'Not remembered', name: nameOf(text), refused: 'It is not what you wrote.' }];
      const id = `said-${crypto.randomUUID()}`;
      remembered.add({ id, text });
      note('maintenance_remember', `You asked to remember: ${nameOf(text)}`, null);
      return [{ text: 'Remembered', name: nameOf(text), to: WHERE, undo: { forget: id } satisfies Undo, made: { kind: 'sentence', id, name: nameOf(text) } }];
    }
    if (!things.length) return [{ text: 'Not forgotten', refused: 'The plan did not say which sentence.' }];
    return things.map((thing: Named) => {
      const was = thing.kind === 'sentence' ? remembered.remove(thing.id) : null;
      if (!was) return { text: 'Not forgotten', name: thing.name, refused: 'It is no longer remembered.' };
      note('maintenance_forget', `You asked to forget: ${nameOf(was.text)}`, null);
      return { text: 'Not remembered any more', name: nameOf(was.text), to: WHERE, undo: { remember: was } satisfies Undo };
    });
  }

  takeBack(undo: unknown): string | null {
    const wanted = undo as Undo;
    if ('forget' in wanted) this.deps.remembered.remove(wanted.forget);
    else this.deps.remembered.add(wanted.remember, wanted.remember.at);
    return null;
  }
}
