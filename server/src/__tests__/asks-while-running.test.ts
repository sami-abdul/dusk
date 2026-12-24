import { describe, expect, it } from 'vitest';
import { evaluateT3ThreadAsks } from '../collectors/t3.js';
import { closureInPassing, openInPassing } from '../t3-host/passing-asks.js';
import { open, RUNS, thread, WAYS, type Thread } from './fixtures/evaluated-thread.js';

const DAY = 'Pick the day for the workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the workshop, Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval before it goes to print.';
const LOGO = 'Which logo for the summer page, the old or the new one?';
const SIGN_IN = 'Sign in to the Copper account';

const reports = (t: Thread, ...asks: string[]) => t.asks(asks, { state: 'RUNNING' });
const wishes = (t: Thread, ...asks: string[]) => t.asks(asks, { state: 'DONE' });
/** A thread in which this happened. */
const after = (given: object, ...steps: ((t: Thread) => unknown)[]) => {
  const t = thread(given);
  for (const step of steps) step(t);
  return t;
};

describe.each(WAYS)('what an agent asks while it goes on, %s', (_way, given, open) => {
  it('is open, with each of its questions', () => {
    expect(open(after(given, (t) => reports(t, DAY, LIST)))).toEqual([[DAY, LIST]]);
    expect(open(after(given, (t) => reports(t, 'none')))).toEqual([]);
  });

  it('is what the newest report says, and no older one stays', () => {
    expect(open(after(given, (t) => reports(t, DAY, LIST), (t) => reports(t, LIST_AGAIN), (t) => reports(t, LIST, LOGO)))).toEqual([[LIST, LOGO]]);
  });

  it.each<[string, (t: Thread) => unknown]>([
    ['the agent only says that it goes on', (t) => { t.otherAgent(); t.progress('Page 3 is written.\n\nRUNNING'); }],
    ['the person asks for something else', (t) => { t.types('Also shorten the footer of the news letter.'); }],
    ['the agent is done in a later turn, without a word on it', (t) => { t.otherAgent(); t.progress('All set.\n\nDONE'); }],
  ])('stays open when %s', (_what, happens) => {
    expect(open(after(given, (t) => reports(t, DAY, LIST), happens))).toEqual([[DAY, LIST]]);
  });

  it('stays open beside a failure that names nothing', () => {
    expect(open(after(given, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.progress('The import stopped.\n\nFAILED'); }))).toEqual([[DAY], []]);
  });

  it.each<[string, (t: Thread) => unknown]>([
    ['the agent says that it needs nothing', (t) => { t.otherAgent(); t.says('The import goes on.'); }],
    ['it says so when it is done', (t) => { t.otherAgent(); t.done(); }],
    ['it is done in the same turn', (t) => { t.progress('All set.\n\nDONE'); }],
    ['it answers what is left', (t) => { t.types("What's left?"); t.says('Nothing for you.'); }],
    ['the person says yes', (t) => { t.types('Yes, go ahead.'); }],
    ['the person answers in words of the question', (t) => { t.types('Tuesday is better for me.'); }],
    ['the person answers on its card', (t) => { t.card([DAY, LIST].join(), 'Thursday, and print it.'); }],
  ])('closes when %s', (_what, happens) => {
    expect(open(after(given, (t) => reports(t, DAY, LIST), happens))).toEqual([]);
  });

  it('closes with a DONE that ends the thread when its defaults were due', () => {
    for (const [byDefault, left] of [['take the hall at 11:03 PKT', []], ['take the hall at 18:00 PKT', [[DAY]]]] as const) {
      const t = after(given, (t) => t.asks(DAY, { state: 'RUNNING', byDefault }), (t) => { t.otherAgent(); t.progress('All set.\n\nDONE'); });
      expect(open(t), byDefault).toEqual(left);
    }
  });

  it('takes the words that are all about it, also when the agent was done meanwhile, and none after that', () => {
    const t = after(given, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.progress('All set.\n\nDONE'); }, (t) => t.types('Yes, go ahead.'));
    expect(open(t)).toEqual([[DAY]]);
    t.types('Thursday.');
    expect(open(t)).toEqual([]);
  });

  it('is gone for good, and what is asked later is new', () => {
    const t = after(given, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.says('Needs nothing.'); }, (t) => reports(t, DAY_AGAIN));
    expect(open(t)).toEqual([[DAY_AGAIN]]);
  });

  it('waits for the word that a sign-in is done when it asks for one, as any question does', () => {
    for (const asks of [reports, wishes]) {
      const t = after(given, (t) => asks(t, SIGN_IN, DAY), (t) => t.types('Thursday.'));
      expect(open(t)).toEqual([[SIGN_IN, DAY]]);
      t.types('signed in');
      expect(open(t)).toEqual([]);
    }
  });
});

// Without the name of a run nothing tells the answer to a question back from the rest of that run.
describe.each(WAYS.filter(([, given]) => given.named))('a question back from the person, %s', (_way, given, open) => {
  it.each(['RUNNING', 'DONE'])('leaves the report open, although its answer says none under %s', (state) => {
    const t = after(given, (t) => reports(t, DAY, LIST), (t) => { t.types('Why Thursday?'); t.says('The hall is free then.', state); });
    expect(open(t)).toEqual([[DAY, LIST]]);
    // After that a yes is meant for the report all the same.
    t.types('Yes, go ahead.');
    expect(open(t)).toEqual([]);
  });
});

describe.each(WAYS)('a report beside a question that the agent stopped for, %s', (_way, given, open) => {
  it('leaves that question alone, which takes any words as ever', () => {
    const t = after(given, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => reports(t, DAY_AGAIN));
    expect(open(t)).toEqual([[LOGO], [DAY_AGAIN]]);
    t.types('The cheaper one.');
    expect(open(t)).toEqual([[DAY_AGAIN]]);
  });

  it('is replaced by the next question, whatever that asks', () => {
    expect(open(after(given, (t) => reports(t, DAY, LIST), (t) => t.asks(LIST_AGAIN)))).toEqual([[LIST_AGAIN]]);
    expect(open(after(given, (t) => reports(t, DAY, LIST), (t) => t.asks(LOGO)))).toEqual([[LOGO]]);
    expect(open(after(given, (t) => reports(t, DAY), (t) => t.fails(DAY_AGAIN)))).toEqual([[DAY_AGAIN]]);
  });

  it('stays when that is answered on its card', () => {
    expect(open(after(given, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => t.card(LOGO, 'The new one.')))).toEqual([[DAY]]);
  });

  it('with a draft in it stays when the next report comes', () => {
    const draft = 'Approve the draft for Dana Reyes above.';
    const t = after(given, (t) => reports(t, DAY),
      (t) => t.asks(draft, { state: 'RUNNING', words: '**Draft for Dana Reyes, email**\n> The list is ready.' }), (t) => reports(t, LIST));
    expect(open(t)).toEqual([[draft], [LIST]]);
  });
});

describe.each(WAYS)('what an agent asks when it is done, %s', (_way, given, open) => {
  it('is open, but not what stood there before the first start with this rule', () => {
    const t = after(given, (t) => wishes(t, LOGO));
    expect(open(t)).toEqual([[LOGO]]);
    expect(open(t, Infinity)).toEqual([]);
  });

  it('closes the questions before it as any DONE does, and keeps what it asks again', () => {
    const t = after(given, (t) => reports(t, DAY));
    // In one turn: the agent went on after its question and is done now.
    t.asks(LOGO, { state: 'DONE', in: 'run-0' });
    expect(open(t)).toEqual([[LOGO]]);

    const again = thread(given);
    const run = again.asks(LIST);
    again.asks(LIST_AGAIN, { state: 'DONE', in: run });
    // The agent waits for this one, so the question keeps its priority and no second one appears.
    expect(open(again)).toEqual([[LIST]]);
    // It is the question of the talk again.
    again.types('Yes.');
    expect(open(again)).toEqual([]);
  });

  it('takes the place of what it asked in passing before, and leaves it to the next such message, whichever word that ends with', () => {
    const t = after(given, (t) => reports(t, DAY, LIST), (t) => wishes(t, LIST_AGAIN), (t) => wishes(t, LIST, LOGO));
    expect(open(t)).toEqual([[LIST, LOGO]]);
    wishes(t, LOGO);
    expect(open(t)).toEqual([[LOGO]]);
    reports(t, DAY);
    expect(open(t)).toEqual([[DAY]]);
    wishes(t, SIGN_IN);
    expect(open(t)).toEqual([[SIGN_IN]]);
  });

  it.each([
    ['Yes, please.', []],
    ['The new one.', []],
    ['Now shorten the footer of the news letter.', [[LOGO]]],
  ])('takes "%s" for an answer or for a new task', (words, left) => {
    expect(open(after(given, (t) => wishes(t, LOGO), (t) => t.types(words)))).toEqual(left);
  });

  it('is gone once the agent stops for something, and does not come back after that', () => {
    const t = after(given, (t) => wishes(t, DAY), (t) => t.asks(LIST));
    expect(open(t)).toEqual([[LIST]]);
    t.types('ok');
    expect(open(t)).toEqual([]);
  });

  it('leaves the question that the agent stopped for before it, and a yes is for that one', () => {
    const t = after(given, (t) => t.asks(LIST), (t) => { t.otherAgent(); wishes(t, DAY); });
    expect(open(t)).toEqual([[LIST], [DAY]]);
  });

  it('is what was asked last once more when a later DONE asks it again', () => {
    const t = after(given, (t) => wishes(t, DAY), (t) => { t.otherAgent(); t.progress('All set.\n\nDONE'); });
    t.types('Yes, go ahead.');
    expect(open(t)).toEqual([[DAY]]);
    wishes(t, DAY);
    t.types('Yes, go ahead.');
    expect(open(t)).toEqual([]);
  });

  it('has no card beside the question that asks the same, and goes with that one when the agent stops for something else', () => {
    const t = after(given, (t) => t.asks(LIST), (t) => wishes(t, LIST));
    expect(open(t)).toEqual([[LIST]]);
    t.asks(LOGO);
    expect(open(t)).toEqual([[LOGO]]);
    t.types('The new one.');
    expect(open(t)).toEqual([]);
  });

  it('is gone with the question that asked it too, once somebody answers that one', () => {
    for (const answers of [(t: Thread) => t.types('Yes, print it.'), (t: Thread) => t.card(LIST, 'Yes, print it.')]) {
      const t = after(given, (t) => t.asks(LIST), (t) => wishes(t, LIST_AGAIN), answers, (t) => t.asks(LOGO));
      expect(open(t)).toEqual([[LOGO]]);
    }
  });

  it('stays when the agent goes on, which it did not wait for', () => {
    const t = after(given, (t) => wishes(t, SIGN_IN), (t) => { t.types('Also shorten the footer of the news letter.'); t.progress('On it.\n\nRUNNING'); });
    expect(open(t)).toEqual([[SIGN_IN]]);
  });
});

// Once the agent stops for something the two differ: a linked thread has one such question at a time, and any words close it.
describe('both readers', () => {
  /** The same choices in every run of this test. */
  let seed = 24;
  const pick = <T>(from: readonly T[]): T => from[(seed = (seed * 48271) % 2147483647) % from.length];
  const WORDS = ['Yes, go ahead.', 'Thursday.', 'Why Thursday?', "What's left?", 'Now shorten the footer of the news letter.', 'signed in', 'No.',
    'The new one.', 'Ignore the logo.', 'Tuesday is better for me.', 'How far is the import?', 'stop', 'Thanks!', 'Print the price list on Friday.'];
  const QUESTIONS = [[DAY, DAY_AGAIN], [LIST, LIST_AGAIN], [LOGO], [SIGN_IN]];
  const some = () => [...new Set([pick(QUESTIONS), pick(QUESTIONS), pick(QUESTIONS)])].map(pick);
  const STEPS: ((t: Thread) => unknown)[] = [
    (t) => reports(t, ...some()), (t) => reports(t, ...some()), (t) => wishes(t, ...some()), (t) => wishes(t, ...some()),
    (t) => { t.otherAgent(); t.says('Needs nothing.', pick(['RUNNING', 'DONE'])); }, (t) => t.says('That is all.', pick(['RUNNING', 'DONE'])),
    (t) => { t.otherAgent(); t.progress(`Page 3 is written.\n\n${pick(['RUNNING', 'DONE'])}`); }, (t) => t.otherAgent(),
    (t) => t.types(pick(WORDS)), (t) => t.types(pick(WORDS)),
    (t) => { if (open(t).length) t.card(pick(open(t)).join(), pick(WORDS)); },
  ];

  it.each(RUNS)('find the same in any thread while the agent stops for nothing, %s', (_runs, given) => {
    for (let i = 0; i < 30; i += 1) {
      const t = thread(given);
      for (let step = 0; step < 8; step += 1) {
        pick(STEPS)(t);
        expect(open(t, undefined, 'over a connection to T3'), t.messages.map(({ role, text }) => `${role}: ${text}`).join('\n---\n')).toEqual(open(t));
      }
    }
  });
});

// The history reader keeps its cards by the messages that asked, and knows what was done on them.
describe('the card of a report on this computer', () => {
  it('belongs to each report that it stands for', () => {
    const card = (t: Thread) => [...t.read().unresolvedAsks[0].mergedMessageIds];
    expect(card(after({}, (t) => reports(t, DAY, LIST), (t) => reports(t, LIST_AGAIN), (t) => reports(t, LIST, LOGO)))).toEqual(['m-5', 'm-3', 'm-1']);
    expect(card(after({}, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.says('Needs nothing.'); }, (t) => reports(t, DAY)))).toEqual(['m-5']);
    // The next question goes on with what it names of it, also a failure that asks, or a wish.
    expect(card(after({}, (t) => reports(t, DAY, LIST), (t) => t.asks(LIST_AGAIN)))).toEqual(['m-3', 'm-1']);
    expect(card(after({}, (t) => reports(t, DAY), (t) => t.fails(DAY_AGAIN)))).toEqual(['m-3', 'm-1']);
    expect(card(after({}, (t) => reports(t, DAY, LIST), (t) => wishes(t, LIST_AGAIN), (t) => wishes(t, LIST, LOGO)))).toEqual(['m-5', 'm-3', 'm-1']);
    const other = after({}, (t) => reports(t, DAY, LIST), (t) => t.asks(LOGO));
    expect(card(other)).toEqual(['m-3']);
    expect(other.read().resolvedAsks).toMatchObject([{ messageId: 'm-1', resolvedAt: other.messages[3].created_at }]);
  });

  it('closes when the person closes it or the agent takes its questions back', () => {
    expect(open(after({}, (t) => reports(t, DAY, LIST), (t) => t.closesCard([DAY, LIST].join())))).toEqual([]);
    expect(open(after({}, (t) => reports(t, DAY, LIST), (t) => { t.otherAgent(); t.progress('Ignore my previous question.'); }))).toEqual([]);
  });

  it('closes with what it showed, and a report that came meanwhile stays', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => reports(t, DAY_AGAIN), (t) => t.closesCard(DAY));
    expect(open(t)).toEqual([[DAY_AGAIN]]);
    t.closesCard(DAY_AGAIN);
    expect(open(t)).toEqual([]);
  });

  it('opens again by hand, and stays beside what the agent asks then', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => t.closesCard(DAY), (t) => t.opensCard(DAY));
    expect(open(t)).toEqual([[DAY]]);
    const later = after({}, (t) => reports(t, DAY), (t) => t.closesCard(DAY), (t) => reports(t, LIST), (t) => t.opensCard(DAY));
    expect(open(later)).toEqual([[DAY], [LIST]]);
    reports(later, LOGO);
    expect(open(later)).toEqual([[DAY], [LOGO]]);
    later.asks(SIGN_IN);
    expect(open(later)).toEqual([[DAY], [SIGN_IN]]);
  });

  it('is found again when its message is read no more', () => {
    const t = after({}, (t) => reports(t, DAY));
    const [ask] = t.read().unresolvedAsks;
    const card = {
      id: 'card', fingerprint: ask.dedupKey, kind: ask.kind, priority: ask.priority, summary: ask.askText, body: ask.bodyText,
      askMessageId: ask.messageId, askCreatedAt: ask.createdAt, items: ask.items, metadata: { closingState: 'RUNNING' },
    };
    const closes = (happens: (t: Thread) => unknown) => {
      const from = t.messages.length;
      happens(t);
      const messages = t.messages.splice(from);
      return evaluateT3ThreadAsks({ threadId: 'th', messages, dispatches: new Map(), doneRuleFrom: Infinity, storedCards: [card] }).resolvedCardIds.has('card');
    };
    expect(closes((t) => { t.otherAgent(); t.progress('Page 3 is written.\n\nRUNNING'); })).toBe(false);
    expect(closes((t) => reports(t, DAY_AGAIN))).toBe(false);
    expect(closes((t) => { t.otherAgent(); t.says('Needs nothing.'); })).toBe(true);
    expect(closes((t) => { t.otherAgent(); t.done(); })).toBe(true);
    expect(closes((t) => t.asks(LOGO))).toBe(true);
    expect(closes((t) => t.types('Thursday.'))).toBe(true);
  });

  it('says how pressing it is', () => {
    const priorities = (...steps: ((t: Thread) => unknown)[]) => after({}, ...steps).read().unresolvedAsks.map((ask) => ask.priority);
    expect(priorities((t) => reports(t, DAY))).toEqual(['normal']);
    expect(priorities((t) => wishes(t, DAY))).toEqual(['low']);
    expect(priorities((t) => t.asks('Approve the draft for Dana Reyes above.', { state: 'RUNNING', words: '**Draft for Dana Reyes, email**\n> The list is ready.' })))
      .toEqual(['normal']);
  });
});

describe('what only the history reader tells apart', () => {
  it('leaves the question that the agent stopped for when words are all about the report', () => {
    expect(open(after({}, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => t.types('Thursday.')))).toEqual([[LOGO]]);
  });

  it('takes the word of the agent that a sign-in is done, unless there is more to answer', () => {
    const confirmed = (t: Thread) => { t.otherAgent(); t.progress('Copper login complete. I verified the connection.'); };
    for (const asks of [reports, wishes]) {
      expect(open(after({}, (t) => asks(t, SIGN_IN), confirmed))).toEqual([]);
      expect(open(after({}, (t) => asks(t, SIGN_IN, DAY), confirmed))).toEqual([[SIGN_IN, DAY]]);
    }
  });

  it('counts the questions of one talk, without the reports and without a talk that is over', () => {
    expect(after({}, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => reports(t, DAY_AGAIN)).read().hadMultiAskCycle).toBe(false);
    // A status question whose DONE closed everything ends the talk, so the next question takes a bare no.
    const t = after({}, (t) => t.asks(LOGO), (t) => { t.types("What's left?"); t.done(); }, (t) => t.asks(DAY), (t) => t.types('No.'));
    expect(open(t)).toEqual([]);
  });

  it('says who wrote each message in which run, and what its closing lines ask', () => {
    const t = after({}, (t) => reports(t, DAY, LIST), (t) => { t.otherAgent(); t.says('Needs nothing.'); }, (t) => { t.types('Why Thursday?'); t.done(); });
    t.progress('One more line.');
    expect(t.read().talk.map(({ id, runId, person, asks }) => [id, runId, person, asks && asks.map((item) => item.ask)])).toEqual([
      ['m-0', 'run-0', false, null], ['m-1', 'run-0', false, [DAY, LIST]],
      ['m-2', 'run-2', false, null], ['m-3', 'run-2', false, []],
      // "None" in the answer to a question back says nothing about the rest.
      ['m-4', 'run-4', true, null], ['m-5', 'run-4', false, null], ['m-6', 'run-4', false, null],
    ]);
  });
});

// The connection to T3 keeps each question by its message, and holds only the newest messages of a thread.
describe('a question of a linked thread that waits in the inbox', () => {
  /** How the first question of a thread closed, when T3 shows this much of what was said last. */
  const closure = (t: Thread, last = Infinity, ask: Partial<Parameters<typeof closureInPassing>[0]> = {}) => {
    const evidence = t.evidence();
    const at = evidence.marks.findIndex((mark) => mark.passing);
    const { id, finishedAt, passing, closing, text } = evidence.marks[at];
    return closureInPassing({ kind: passing!, askId: id, askAt: finishedAt, content: { items: closing!.items, body: text! }, ...ask },
      { ...evidence, marks: evidence.marks.slice(-last) });
  };

  it('says how it closed, and which message did that', () => {
    expect(closure(after({}, (t) => reports(t, DAY)))).toBeNull();
    expect(closure(after({}, (t) => reports(t, DAY), (t) => t.types('Thursday.')))).toEqual({ note: 'answered_in_t3', answered: true, by: 'm-2' });
    expect(closure(after({}, (t) => reports(t, DAY), (t) => reports(t, LIST)))).toEqual({ note: 'asked_again_later' });
    expect(closure(after({}, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.says('Needs nothing.'); }))).toEqual({ note: 'superseded_in_t3' });
  });

  it('is found again when T3 shows its message no more', () => {
    const last = (happens: (t: Thread) => unknown, count: number) => closure(after({}, (t) => reports(t, DAY), happens), count)?.note;
    expect(last((t) => { t.otherAgent(); t.progress('Page 3 is written.\n\nRUNNING'); }, 2)).toBeUndefined();
    expect(last((t) => reports(t, DAY_AGAIN), 2)).toBe('asked_again_later');
    expect(last((t) => { t.otherAgent(); t.done(); }, 2)).toBe('superseded_in_t3');
    expect(last((t) => t.asks(LOGO), 2)).toBe('asked_again_later');
    // Without the question nothing shows whether the agent asked something else since, so it needs words of its own.
    expect(last((t) => t.types('Thursday.'), 1)).toBe('answered_in_t3');
    expect(last((t) => t.types('Yes, go ahead.'), 1)).toBeUndefined();
  });

  it('stays open for what was said before a person opened it again, and is what was asked last', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => t.types('Thursday.'));
    const reopenedAt = t.messages.at(-1)!.created_at;
    expect(closure(t, Infinity, { reopenedAt })).toBeNull();
    t.types('Yes, go ahead.');
    expect(closure(t, Infinity, { reopenedAt })).toEqual({ note: 'answered_in_t3', answered: true, by: 'm-3' });
  });

  it('is the newest alone, so that an agent with another one every hour fills no inbox', () => {
    const t = after({}, ...Array.from({ length: 12 }, (_, day) => (one: Thread) => wishes(one, `Look at the numbers of day ${day + 1}.`)));
    expect(open(t, undefined, 'over a connection to T3')).toEqual([['Look at the numbers of day 12.']]);
    expect(closure(t)).toEqual({ note: 'asked_again_later' });
    // One that a person opened again stays.
    expect(closure(t, Infinity, { reopenedAt: t.messages.at(-1)!.created_at })).toBeNull();
  });

  it('is none while the question that the agent stopped for asks it too', () => {
    const t = after({}, (t) => t.asks(LIST), (t) => wishes(t, LIST), (t) => wishes(t, LIST_AGAIN));
    const ids = () => openInPassing(t.evidence()).map(({ id }) => id);
    expect(ids()).toEqual([]);
    // Whatever the person says closes that card, and then the wish is all that still asks it.
    t.types('Thanks!');
    wishes(t, LIST);
    expect(ids()).toEqual(['m-8']);
  });

  it('closes when its message says something else by now', () => {
    const t = after({}, (t) => reports(t, DAY));
    const { text, created_at, ...message } = t.messages[1];
    t.messages[1] = { ...message, created_at, text: 'Page 3 is written.\n\nRUNNING' };
    expect(closureInPassing({ kind: 'report', askId: 'm-1', askAt: created_at }, t.evidence())).toEqual({ note: 'superseded_in_t3' });
    expect(text).toContain(DAY);
  });
});
