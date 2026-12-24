import { describe, expect, it } from 'vitest';
import { evaluateT3ThreadAsks } from '../collectors/t3.js';
import { RUNS, thread } from './fixtures/evaluated-thread.js';

const DAY = 'Pick the day for the workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the workshop, Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval before it goes to print.';
const LOGO = 'Which logo for the summer page, the old or the new one?';
const SIGN_IN = 'Sign in to the Copper account';

type Thread = ReturnType<typeof thread>;
const reports = (t: Thread, ...asks: string[]) => t.asks(asks, { state: 'RUNNING' });
const wishes = (t: Thread, ...asks: string[]) => t.asks(asks, { state: 'DONE' });
/** What is open, one list of questions for each message that asked. */
const open = (t: Thread, from?: number) => t.read(from).unresolvedAsks.map((ask) => ask.items.map((item) => item.ask));
/** A thread in which this happened. */
const after = (given: object, ...steps: ((t: Thread) => unknown)[]) => {
  const t = thread(given);
  for (const step of steps) step(t);
  return t;
};

describe.each(RUNS)('what an agent asks while it goes on, %s', (_name, given) => {
  it('is open, with each of its questions', () => {
    expect(open(after(given, (t) => reports(t, DAY, LIST)))).toEqual([[DAY, LIST]]);
    expect(open(after(given, (t) => reports(t, 'none')))).toEqual([]);
  });

  it('is what the newest report says, and no older one stays', () => {
    const t = after(given, (t) => reports(t, DAY, LIST), (t) => reports(t, LIST_AGAIN), (t) => reports(t, LIST, LOGO));
    const [ask] = t.read().unresolvedAsks;
    expect(open(t)).toEqual([[LIST, LOGO]]);
    // The card of an older one belongs to it.
    expect([...ask.mergedMessageIds]).toEqual(['m-5', 'm-3', 'm-1']);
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
    ["it answers what is left", (t) => { t.types("What's left?"); t.says('Nothing for you.'); }],
    ['the person says yes', (t) => { t.types('Yes, go ahead.'); }],
    ['the person answers in words of the question', (t) => { t.types('Tuesday is better for me.'); }],
    ['the person closes its card', (t) => { t.closesCard([DAY, LIST].join()); }],
    ['the agent takes it back', (t) => { t.otherAgent(); t.progress('Ignore my previous question.'); }],
  ])('closes when %s', (_what, happens) => {
    expect(open(after(given, (t) => reports(t, DAY, LIST), happens))).toEqual([]);
  });

  it('closes with a DONE that ends the thread when its defaults were due', () => {
    for (const [byDefault, left] of [['take the hall at 11:03 PKT', []], ['take the hall at 18:00 PKT', [[DAY]]]] as const) {
      const t = after(given, (t) => t.asks(DAY, { state: 'RUNNING', byDefault }), (t) => { t.otherAgent(); t.progress('All set.\n\nDONE'); });
      expect(open(t), byDefault).toEqual(left);
    }
  });

  it('is gone for good, and what is asked later is new', () => {
    const t = after(given, (t) => reports(t, DAY), (t) => { t.otherAgent(); t.says('Needs nothing.'); }, (t) => reports(t, DAY));
    expect([...t.read().unresolvedAsks[0].mergedMessageIds]).toEqual(['m-5']);
  });
});

describe('a report beside a question that the agent stopped for', () => {
  it('leaves that question alone, and is no part of its talk', () => {
    const t = after({}, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => reports(t, DAY_AGAIN));
    expect(open(t)).toEqual([[DAY_AGAIN], [LOGO]]);
    expect(t.read().hadMultiAskCycle).toBe(false);
    // Any words answer the question that the agent waits for, as ever.
    t.types('The cheaper one.');
    expect(open(t)).toEqual([[DAY_AGAIN]]);
  });

  it('takes the words that are for it', () => {
    const t = after({}, (t) => t.asks(LOGO), (t) => reports(t, DAY), (t) => t.types('Thursday.'));
    expect(open(t)).toEqual([[LOGO]]);
  });

  it('is replaced by the next question, which goes on with what it names', () => {
    const t = after({}, (t) => reports(t, DAY, LIST), (t) => t.asks(LIST_AGAIN));
    expect(open(t)).toEqual([[LIST_AGAIN]]);
    expect([...t.read().unresolvedAsks[0].mergedMessageIds]).toEqual(['m-3', 'm-1']);
    expect(t.read().resolvedAsks).toEqual([]);

    const other = after({}, (t) => reports(t, DAY, LIST), (t) => t.asks(LOGO));
    expect(open(other)).toEqual([[LOGO]]);
    expect(other.read().resolvedAsks).toMatchObject([{ messageId: 'm-1', resolvedAt: other.messages[3].created_at }]);
  });

  it('is replaced by a failure that asks, too', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => t.fails(DAY_AGAIN));
    expect([...t.read().unresolvedAsks[0].mergedMessageIds]).toEqual(['m-3', 'm-1']);
  });

  it('with a draft in it stays when the next report comes', () => {
    const t = thread();
    reports(t, DAY);
    t.asks('Approve the draft for Dana Reyes above.', { state: 'RUNNING', words: '**Draft for Dana Reyes, email**\n> The list is ready.' });
    reports(t, LIST);
    expect(open(t)).toEqual([[LIST], ['Approve the draft for Dana Reyes above.']]);
    expect(t.read().unresolvedAsks[1].priority).toBe('normal');
  });
});

describe('a question back from the person', () => {
  it.each(['RUNNING', 'DONE'])('leaves the report open, although its answer says none under %s', (state) => {
    const t = after({}, (t) => reports(t, DAY, LIST), (t) => { t.types('Why Thursday?'); t.says('The hall is free then.', state); });
    expect(open(t)).toEqual([[DAY, LIST]]);
    // After that a yes is meant for the report all the same.
    t.types('Yes, go ahead.');
    expect(open(t)).toEqual([]);
  });
});

describe('the card of a report', () => {
  it('closes with what it showed, and a report that came meanwhile stays', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => reports(t, DAY_AGAIN), (t) => t.closesCard(DAY));
    expect(open(t)).toEqual([[DAY_AGAIN]]);
    t.closesCard(DAY_AGAIN);
    expect(open(t)).toEqual([]);
  });

  it('opens again by hand, unless a newer report took its place', () => {
    const t = after({}, (t) => reports(t, DAY), (t) => t.closesCard(DAY), (t) => t.opensCard(DAY));
    expect(open(t)).toEqual([[DAY]]);
    const later = after({}, (t) => reports(t, DAY), (t) => t.closesCard(DAY), (t) => reports(t, LIST), (t) => t.opensCard(DAY));
    expect(open(later)).toEqual([[LIST]]);
  });

  it('is found again when its message is read no more', () => {
    const t = after({}, (t) => reports(t, DAY));
    const [ask] = t.read().unresolvedAsks;
    const card = {
      id: 'card', fingerprint: ask.dedupKey, kind: ask.kind, priority: ask.priority, summary: ask.askText, body: ask.bodyText,
      askMessageId: ask.messageId, askCreatedAt: ask.createdAt, items: ask.items,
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
});

describe('a sign-in in a report', () => {
  it('closes when the agent confirms it, unless there is more to answer', () => {
    const confirmed = (t: Thread) => { t.otherAgent(); t.progress('Copper login complete. I verified the connection.'); };
    expect(open(after({}, (t) => reports(t, SIGN_IN), confirmed))).toEqual([]);
    expect(open(after({}, (t) => reports(t, SIGN_IN, DAY), confirmed))).toEqual([[SIGN_IN, DAY]]);
    expect(open(after({}, (t) => reports(t, SIGN_IN), (t) => t.types('signed in')))).toEqual([]);
  });
});

describe('what an agent asks when it is done', () => {
  it('is open, but not what stood there before the first start with this rule', () => {
    const t = after({}, (t) => wishes(t, LOGO));
    expect(open(t)).toEqual([[LOGO]]);
    expect(t.read().unresolvedAsks[0].priority).toBe('low');
    expect(open(t, Infinity)).toEqual([]);
  });

  it('closes the questions before it as any DONE does, and keeps what it asks again', () => {
    const t = after({}, (t) => reports(t, DAY));
    // In one turn: the agent went on after its question and is done now.
    t.asks(LOGO, { state: 'DONE', in: 'run-0' });
    expect(open(t)).toEqual([[LOGO]]);

    const again = thread();
    const run = again.asks(LIST);
    again.asks(LIST_AGAIN, { state: 'DONE', in: run });
    // The agent waits for this one, so the question keeps its priority and no second one appears.
    expect(open(again)).toEqual([[LIST]]);
    // It is the question of the talk again.
    again.types('Yes.');
    expect(open(again)).toEqual([]);
  });

  it('takes the place of a report, and of the same wish before it', () => {
    const t = after({}, (t) => reports(t, DAY, LIST), (t) => wishes(t, LIST_AGAIN), (t) => wishes(t, LIST, LOGO));
    expect(open(t)).toEqual([[LIST, LOGO]]);
    expect([...t.read().unresolvedAsks[0].mergedMessageIds]).toEqual(['m-5', 'm-3', 'm-1']);
    // This one asks for less, so the other question would be lost.
    wishes(t, LOGO);
    expect(open(t)).toEqual([[LIST, LOGO]]);
  });

  it('is not replaced by a report, and goes on in a question that names all of it', () => {
    const t = after({}, (t) => wishes(t, LOGO), (t) => reports(t, DAY));
    expect(open(t)).toEqual([[DAY], [LOGO]]);
    t.asks([DAY_AGAIN, LOGO]);
    expect(open(t)).toEqual([[DAY_AGAIN, LOGO]]);
    expect([...t.read().unresolvedAsks[0].mergedMessageIds]).toEqual(['m-5', 'm-3', 'm-1']);
  });

  it.each([
    ['Yes, please.', []],
    ['The new one.', []],
    ['Now shorten the footer of the news letter.', [[LOGO]]],
  ])('takes "%s" for an answer or for a new task', (words, left) => {
    expect(open(after({}, (t) => wishes(t, LOGO), (t) => t.types(words)))).toEqual(left);
  });
});

describe('the talk of a thread', () => {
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
