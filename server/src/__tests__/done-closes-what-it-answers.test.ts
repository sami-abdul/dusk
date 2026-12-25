import { describe, expect, it } from 'vitest';
import { evaluateT3ThreadAsks } from '../collectors/t3.js';
import { RUNS, thread } from './fixtures/evaluated-thread.js';

const VENUE = 'Which venue for Friday, the mill or the barn?';
const MENU = 'Which menu for the dinner, fish or pasta?';
const LABEL = 'Which label colour, red or blue?';
const BAND = 'Which band, jazz or swing?';
const SIGN_IN = 'Sign in to the Copper account';
const RELEASE = 'Reply "go" or "ship it" to release the new version.';
const THREE = [VENUE, MENU, LABEL];
const [DANA, MIA] = ['Dana Reyes', 'Mia Chen'].map((name) => `Send the email to ${name}.`);

/** One card that asks three things. */
const three = (given = {}) => {
  const t = thread(given);
  t.asks(THREE);
  return t;
};
/** The agent hands over a text to send. It waits for an answer of its own, whatever the agent asks after it. */
const drafts = (t: ReturnType<typeof thread>, ask: string) => {
  const name = ask.slice('Send the email to '.length, -1);
  t.asks(ask, { words: `**Draft for ${name}, email**\nHi ${name.split(' ')[0]}, the venue is booked for Friday.` });
};
/** Three cards: two texts to send, and the question after them. */
const beside = (given = {}) => {
  const t = thread(given);
  for (const ask of [DANA, MIA]) drafts(t, ask);
  t.asks(LABEL);
  return t;
};
/** Asks this, and the person closes its card and opens it again, so it stays beside what comes after it. */
const opensAgain = (t: ReturnType<typeof thread>, ask: string) => { t.asks(ask); t.closesCard(ask); t.opensCard(ask); };

describe.each(RUNS)('a DONE closes only what it answers, %s', (_name, given) => {
  const answer = (t: ReturnType<typeof thread>, ask: string, words: string) => t.card(ask, words, { on: THREE });

  it.each<[string, (t: ReturnType<typeof thread>) => void]>([
    ['each DONE follows its answer', (t) => { answer(t, VENUE, 'The mill.'); t.done(); answer(t, MENU, 'Fish.'); t.done(); }],
    ['the DONEs name what they answer', (t) => {
      answer(t, VENUE, 'The mill.'); t.done(undefined, 'The mill is booked for Friday.'); answer(t, MENU, 'Fish.'); t.done(undefined, 'Fish it is.');
    }],
    ['both answers come before the first DONE', (t) => {
      const [first, second] = [answer(t, VENUE, 'The mill.'), answer(t, MENU, 'Fish.')];
      t.done(first); t.done(second);
    }],
    ['one DONE answers both, and a later one something else', (t) => {
      answer(t, VENUE, 'The mill.'); answer(t, MENU, 'Fish.'); t.done(); t.otherAgent(); t.done();
    }],
    ['a question back on the card comes in between', (t) => {
      answer(t, VENUE, 'The mill.'); t.done(); answer(t, LABEL, 'Which red do you mean?'); t.done(); answer(t, MENU, 'Fish.'); t.done();
    }],
    ['a question back typed in T3 comes in between', (t) => {
      answer(t, VENUE, 'The mill.'); t.done(); t.types('How much is the barn?'); t.done(); answer(t, MENU, 'Fish.'); t.done();
    }],
    ['another agent writes in between', (t) => { answer(t, VENUE, 'The mill.'); t.done(); t.otherAgent(); t.done(); answer(t, MENU, 'Fish.'); t.done(); }],
    ['the agent says it goes on in between', (t) => { answer(t, VENUE, 'The mill.'); t.says('Booking it.'); answer(t, MENU, 'Fish.'); t.done(); t.otherAgent(); t.done(); }],
  ])('leaves the card for its third question when %s', (_what, happens) => {
    const t = three(given);
    happens(t);
    expect(t.open()).toEqual([THREE.join()]);
  });

  it.each<[string, (t: ReturnType<typeof thread>) => void]>([
    ['each DONE follows its answer', (t) => { t.card(DANA, 'It is sent.'); t.done(); t.card(LABEL, 'Red.'); t.done(); }],
    ['both answers come before the first DONE', (t) => {
      const [first, second] = [t.card(DANA, 'It is sent.'), t.card(LABEL, 'Red.')];
      t.done(first); t.done(second);
    }],
    ['one DONE answers both, and a later one something else', (t) => {
      t.card(DANA, 'It is sent.'); t.card(LABEL, 'Red.'); t.done(); t.otherAgent(); t.done();
    }],
    ['the first answer is typed in T3 and names its card', (t) => { t.types('I sent it to Dana Reyes.'); t.done(); t.card(LABEL, 'Red.'); t.done(); }],
    ['the second answer is typed in T3 and names its card', (t) => { t.card(DANA, 'It is sent.'); t.done(); t.types('Red for the label.'); t.done(); }],
    ['the person closes one card without an answer', (t) => { t.card(DANA, 'It is sent.'); t.closesCard(LABEL); t.done(); t.otherAgent(); t.done(); }],
  ])('leaves the text that nobody dealt with when %s', (_what, happens) => {
    const t = beside(given);
    happens(t);
    expect(t.open()).toEqual([MIA]);
  });

  it('leaves everything after a question back, on a card or in T3', () => {
    for (const ask of ['on the card', 'in T3']) {
      for (const [t, on] of [[three(given), THREE], [beside(given), [LABEL]]] as const) {
        const before = t.open();
        if (ask === 'in T3') t.types('Which red do you mean?');
        else t.card(LABEL, 'Which red do you mean?', { on: [...on], closes: false });
        t.done();
        expect(t.open(), ask).toEqual(before);
      }
    }
  });

  it.each([["What's left?"], ['any updates?'], ['All done?']])('closes them all when it answers %s', (words) => {
    for (const t of [three(given), beside(given)]) {
      t.types(words); t.done();
      expect(t.open()).toEqual([]);
    }
  });

  it.each([
    ['ping', [three, beside]],
    ['are you there?', [three, beside]],
    // Said to the only question that waits, this counts as an answer to it.
    ['Thanks!', [beside]],
  ])('closes none when it answers %s', (words, cards) => {
    for (const make of cards) {
      const t = make(given);
      const before = t.open();
      t.types(words); t.done();
      expect(t.open()).toEqual(before);
    }
  });

  it.each([
    ['closes', 'was due', 'take the mill at 11:03 PKT', []],
    ['keeps', 'is not due yet', 'take the mill at 18:00 PKT', [VENUE]],
    ['keeps', 'names no time', 'take the mill', [VENUE]],
    ['keeps', 'is missing', 'none', [VENUE]],
  ])('%s a question whose default %s when the agent goes on by itself', (_does, _what, byDefault, open) => {
    const t = thread(given);
    t.asks(VENUE, { byDefault }); t.otherAgent(); t.done();
    expect(t.open()).toEqual(open);
  });

  it('keeps a question whose default was due when the DONE answers the person', () => {
    const t = thread(given);
    t.asks([VENUE, MENU], { byDefault: 'take the first at 11:03 PKT' }); t.card(MENU, 'Fish.', { on: [VENUE, MENU] }); t.done();
    expect(t.open()).toEqual([[VENUE, MENU].join()]);
  });

  it('closes a failure that asked for nothing once the agent went on by itself, and keeps one that asks', () => {
    for (const [ask, open] of [['none', []], ['Start the import again?', ['failure']]] as const) {
      const t = thread(given);
      t.fails(ask); t.otherAgent('Try it again.'); t.done();
      expect(t.open(), ask).toEqual(open);
    }
  });

  it('closes a question after which the agent went on in the same turn, and nothing older', () => {
    const t = thread(given);
    drafts(t, DANA); t.asks(MENU); t.done();
    expect(t.open()).toEqual([DANA]);
  });
});

describe('words typed in T3', () => {
  it('count for the newest question when they name none, once the agent is done with them', () => {
    const t = beside();
    t.types('Go with the second one.');
    expect(t.open()).toEqual([DANA, MIA, LABEL]);
    t.done();
    expect(t.open()).toEqual([DANA, MIA]);
  });

  it('wait for the DONE to them, and not for one to an answer on a card', () => {
    const t = beside();
    const answered = t.card(DANA, 'It is sent.');
    const typed = t.types('Make it short, please.');
    t.done(answered);
    expect(t.open()).toEqual([MIA, LABEL]);
    t.done(typed);
    expect(t.open()).toEqual([MIA]);
  });

  it('are dealt with too when the agent says DONE only in a later turn', () => {
    const t = beside();
    t.types('Go with the second one.'); t.says('Ordering it.'); t.otherAgent(); t.done();
    expect(t.open()).toEqual([DANA, MIA]);
  });

  it('count for the newest question also when the messages of all of them are read no more', () => {
    const t = thread();
    for (const ask of [VENUE, MENU]) { t.asks(ask); t.closesCard(ask); }
    const cards = t.read().resolvedAsks.map((ask) => ({
      id: ask.askText, fingerprint: ask.dedupKey, kind: ask.kind, priority: ask.priority, summary: ask.askText, body: ask.bodyText,
      askMessageId: ask.messageId, askCreatedAt: ask.createdAt, items: ask.block!.items,
    }));
    for (const ask of [VENUE, MENU]) t.opensCard(ask);
    const from = t.messages.length;
    t.types('Go with the second one.'); t.done();
    const { resolvedCardIds } = evaluateT3ThreadAsks({
      threadId: 'th', messages: t.messages.slice(from), dispatches: new Map(), doneRuleFrom: 0, cardMarks: t.cardMarks, storedCards: cards,
    });
    expect([...resolvedCardIds.keys()]).toEqual([MENU]);
  });

  it('count for none when they speak of an older one without answering it', () => {
    const t = beside();
    t.types('Not Dana Reyes.'); t.done();
    expect(t.open()).toEqual([DANA, MIA, LABEL]);
  });

  it('answer the question of the talk, also after a question back', () => {
    const t = thread();
    t.asks(VENUE); t.types('How much is the barn?'); t.done(); t.types('Then the cheaper one.');
    expect(t.open()).toEqual([]);
  });

  it('are a new task after a DONE that left a question open, unless they are all about it', () => {
    const t = thread();
    t.asks(VENUE); t.otherAgent(); t.done(); t.types('Write the report for Friday.'); t.done();
    expect(t.open()).toEqual([VENUE]);
    t.types('The barn, please.');
    expect(t.open()).toEqual([]);
  });

  it.each([
    ['answer a question in the very words it asks for', 'All set.', ['ship it', 'Go.'], []],
    ['do not when the agent asked something else since', 'All set. Shall I tidy up too?', ['ship it', 'Go.'], [RELEASE]],
    ['do not when they say more than that', 'All set.', ['go through the logs'], [RELEASE]],
  ])('%s after a DONE that left it open', (_what, words, answers, open) => {
    for (const answer of answers) {
      const t = thread();
      t.asks(RELEASE); t.otherAgent(); t.done(undefined, words); t.types(answer);
      expect(t.open(), answer).toEqual(open);
    }
  });

  it('answer a new question, whatever a DONE left open before', () => {
    const t = thread();
    drafts(t, DANA); t.otherAgent(); t.done(); t.asks(MENU); t.types('The cheaper one.');
    expect(t.open()).toEqual([DANA]);
  });

  it.each([
    ['one question', [LABEL], 'Red for the label, and look at the logs.'],
    ['two questions', [VENUE, LABEL], 'Red for the label, and the mill as the venue.'],
  ])('close no newer question when they are for %s that the person opened again', (_what, older, words) => {
    for (const newer of [[MENU], [MENU, BAND]]) {
      const t = thread();
      for (const ask of older) opensAgain(t, ask);
      t.otherAgent(); t.done();
      t.asks(newer);
      t.types(words);
      t.done();
      expect(t.open()).toEqual([...older, newer.join()]);
    }
  });

  it('answer a question that is asked again', () => {
    const t = thread();
    t.asks(VENUE); t.otherAgent(); t.done(); t.asks(VENUE); t.types('The cheaper one.');
    expect(t.open()).toEqual([]);
  });

  it('confirm the one sign-in that waits, and the agent can confirm it too', () => {
    for (const confirm of [
      (t: ReturnType<typeof thread>) => t.types('signed in'),
      (t: ReturnType<typeof thread>) => t.says('Copper login complete. I verified the connection.'),
      (t: ReturnType<typeof thread>) => t.done(undefined, 'Copper login complete. I verified the connection.'),
    ]) {
      const t = thread();
      drafts(t, DANA); t.asks(SIGN_IN); t.otherAgent(); t.done();
      expect(t.open()).toEqual([DANA, SIGN_IN]);
      t.otherAgent(); confirm(t);
      expect(t.open()).toEqual([DANA]);
    }
  });

  it('confirm the one sign-in of the talk, whatever else waits beside it', () => {
    for (const older of [[VENUE], [VENUE, MENU]]) {
      const t = thread();
      for (const ask of older) opensAgain(t, ask);
      t.otherAgent(); t.done();
      t.asks(SIGN_IN); t.otherAgent(); t.says('Login complete. I verified the connection.');
      expect(t.open()).toEqual(older);
    }
  });

  it('confirm neither of two sign-ins when they do not say which', () => {
    const t = thread();
    opensAgain(t, SIGN_IN); t.otherAgent(); t.done();
    t.asks('Sign in to the Silver account'); t.otherAgent(); t.says('Login complete. I verified the connection.');
    expect(t.open()).toEqual([SIGN_IN, 'Sign in to the Silver account']);
  });

  it('are not those of a prompt that the scheduler sends', () => {
    const t = thread();
    t.asks(VENUE); t.types('Check the numbers.', 'scheduled-task-message:daily:1'); t.done();
    expect(t.open()).toEqual([VENUE]);
  });

  describe.each(['async-answer', 'approval-feedback'])('to a request of T3 itself, which T3 writes down as %s', (kind) => {
    const beside = () => {
      const t = thread();
      t.asks(VENUE); t.otherAgent(); t.answersT3('Pick the menu for the dinner\nFish', kind);
      return t;
    };

    it('answer no question of a run before', () => {
      const t = beside();
      expect(t.open()).toEqual([VENUE]);
      expect(t.read().latestHumanReplyAt).toBeNull();
      t.done();
      expect(t.open()).toEqual([VENUE]);
      t.types('The mill.');
      expect(t.open()).toEqual([]);
    });

    it('answer what the agent asked in the same run', () => {
      const t = thread();
      t.asks(VENUE); t.answersT3('Pick the venue for Friday\nThe mill', kind);
      expect(t.open()).toEqual([]);
    });

    it('leave a question whose default was due to the DONE after them, as without them', () => {
      const t = thread();
      t.asks(VENUE, { byDefault: 'take the mill at 11:03 PKT' }); t.otherAgent(); t.answersT3('Pick the menu for the dinner\nFish', kind);
      expect(t.open()).toEqual([VENUE]);
      t.done();
      expect(t.open()).toEqual([]);
    });

    it('answered whatever was open before this rule', () => {
      expect(beside().open(Infinity)).toEqual([]);
    });
  });
});

describe('the cards of a thread', () => {
  it('leave a yes typed in T3 for the one question that is still open', () => {
    const t = beside();
    t.card(DANA, 'It is sent.'); t.closesCard(MIA); t.types('Yes, go ahead.');
    expect(t.open()).toEqual([]);
  });

  it('take a question that closed out of the talk for good', () => {
    const t = thread();
    t.asks(VENUE); t.card(VENUE, 'The mill.'); t.done(); t.asks(MENU); t.types('The cheaper one.');
    expect(t.open()).toEqual([]);
  });

  it.each<[string, string[], (t: ReturnType<typeof thread>) => void]>([
    ['open through a later DONE', [VENUE], (t) => { t.otherAgent(); t.done(); }],
    ['open through a question back', [VENUE], (t) => { t.card(VENUE, 'How much is the barn?', { closes: false }); t.done(); }],
    ['open when it is asked anew', [VENUE], (t) => { t.asks(VENUE); }],
    ['until words are typed in T3', [], (t) => { t.types('The cheaper one.'); }],
    ['until it is answered on its card', [], (t) => { t.card(VENUE, 'The mill.'); }],
    ["until the agent says that nothing is left", [], (t) => { t.types("What's left?"); t.done(); }],
  ])('keep a question that was opened again by hand %s', (_until, open, happens) => {
    for (const closes of [
      (t: ReturnType<typeof thread>) => { t.otherAgent(); t.done(); },
      (t: ReturnType<typeof thread>) => { t.types('The mill.'); t.done(); },
      (t: ReturnType<typeof thread>) => { t.closesCard(VENUE); },
    ]) {
      const t = thread();
      t.asks(VENUE, { byDefault: 'take the mill at 11:03 PKT' });
      closes(t);
      expect(t.open()).toEqual([]);
      t.opensCard(VENUE);
      expect(t.open()).toEqual([VENUE]);
      happens(t);
      expect(t.open()).toEqual(open);
    }
  });
});

describe('a reading that begins in the middle of a thread', () => {
  it.each(RUNS)('takes no DONE for one that nobody led to when it does not show what did, %s', (_name, given) => {
    const t = thread(given);
    t.asks(VENUE); t.fails(); t.card(VENUE, 'The mill.'); t.done();
    const [ask] = t.read().unresolvedAsks;
    const card = { id: 'failure', fingerprint: ask.dedupKey, kind: ask.kind, priority: ask.priority, summary: ask.askText,
      body: ask.bodyText, askMessageId: ask.messageId, askCreatedAt: ask.createdAt, items: ask.block!.items };
    const begins = t.messages.length;
    t.types('Write the report.');
    for (const page of [1, 2, 3]) t.progress(`Page ${page} is written.`);
    /** Whether the failure is still open for a reading that holds the person's message, and for one that does not. */
    const waits = () => [begins, begins + 2].map((from) => !evaluateT3ThreadAsks({
      threadId: 'th', messages: t.messages.slice(from), dispatches: new Map(), doneRuleFrom: 0, storedCards: [card],
    }).resolvedCardIds.has('failure'));
    t.done();
    expect(waits()).toEqual([true, true]);
    // Both hold all of the next turn, which no person led to.
    t.otherAgent(); t.done();
    expect(waits()).toEqual([false, false]);
  });
});

describe('what was written before the first start with this rule', () => {
  it('is read by the old one, so no old question comes back', () => {
    const t = beside();
    t.card(DANA, 'It is sent.'); t.done(); t.otherAgent(); t.done();
    const start = Date.parse(t.messages.at(-1)!.created_at) + 1;
    expect(t.open()).toEqual([MIA, LABEL]);
    expect(t.open(start)).toEqual([]);
    drafts(t, DANA); t.asks(MENU); t.card(MENU, 'Fish.'); t.done(); t.otherAgent(); t.done();
    expect(t.open(start)).toEqual([DANA]);
  });
});
