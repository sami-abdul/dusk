import crypto from 'node:crypto';
import { REMEMBERED_MAX } from '@dusk/shared';
import { cutText } from '../long-texts.js';
import { standsIn } from '../person-words.js';
import type { MaintenanceDoor, RememberedSentence } from '../types.js';
import type { Hand, Mark, Named, Outcome, Thing, Wanted } from './hand.js';
import type { Remembered } from './remembered.js';

export interface ItselfHandDeps {
  remembered: Remembered;
  /** Tells of a text whether it names a group that is hidden now. Such a sentence goes to no plan. */
  namesHidden: () => (text: string) => boolean;
  /** Starts tidying now. Says why not, or null. */
  tidy: () => string | null;
  /** Looks for the person's workstreams again. */
  find: () => void;
  /** Recent activity. */
  note: (action: string, summary: string, detail: string | null) => void;
}

type Undo = { forget: string; text: string } | { remember: RememberedSentence };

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
    const isHidden = this.deps.namesHidden();
    return {
      remembered: this.deps.remembered.all().filter(({ text }) => !isHidden(text)).map(({ id, text }) => ({ id: mark({ kind: 'sentence', id, name: nameOf(text) }), text })),
    };
  }

  more(): null {
    return null;
  }

  hidden(): (thing: Thing) => boolean {
    const isHidden = this.deps.namesHidden();
    return ({ kind, name = '' }) => kind === 'sentence' && isHidden(name);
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
      const id = crypto.randomUUID();
      const kept = remembered.add({ id, text });
      // The sentence can name a group that is hidden later, and nothing would hide this line then.
      note('maintenance_remember', 'You asked to remember a sentence', null);
      return [{ text: 'Remembered', name: nameOf(kept), to: WHERE, undo: { forget: id, text: kept } satisfies Undo, made: { kind: 'sentence', id, name: nameOf(kept) } }];
    }
    if (!things.length) return [{ text: 'Not forgotten', refused: 'The plan did not say which sentence.' }];
    return things.map((thing: Named) => {
      const was = thing.kind === 'sentence' ? remembered.remove(thing.id) : null;
      if (!was) return { text: 'Not forgotten', name: thing.name, refused: 'It is no longer remembered.' };
      note('maintenance_forget', 'You asked to forget a sentence', null);
      return { text: 'Not remembered any more', name: nameOf(was.text), to: WHERE, undo: { remember: was } satisfies Undo };
    });
  }

  takeBack(undo: unknown): string | null {
    const wanted = undo as Undo;
    const { remembered } = this.deps;
    const now = remembered.all().find(({ id }) => id === ('forget' in wanted ? wanted.forget : wanted.remember.id));
    if ('forget' in wanted) {
      if (now && now.text !== wanted.text) return 'You changed this sentence since, and it stays. You can remove it in Settings.';
      remembered.remove(wanted.forget);
    } else if (!now) remembered.add(wanted.remember, wanted.remember.at);
    return null;
  }
}
