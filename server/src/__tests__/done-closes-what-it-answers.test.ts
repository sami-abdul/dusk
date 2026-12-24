import { describe, expect, it } from 'vitest';
import { readClosingAsk } from '../collectors/closing-card.js';
import { evaluateT3ThreadAsks, parseClosingBlock, type CardMark, type DispatchedReplyRecord, type ThreadEvalMessage } from '../collectors/t3.js';

const VENUE = 'Which venue for Friday, the mill or the barn?';
const MENU = 'Which menu for the dinner, fish or pasta?';
const LABEL = 'Which label colour, red or blue?';
const BAND = 'Which band, jazz or swing?';
const SIGN_IN = 'Sign in to the Copper account';
const RELEASE = 'Reply "go" or "ship it" to release the new version.';
const THREE = [VENUE, MENU, LABEL];

const block = (state: string, ask = 'none', byDefault = 'none') => `${state}\nNeeds operator: ${ask}\nDefault: ${byDefault}`;

/**
 * A thread as its reading sees it, one message a minute. `run` is what T3 names on a message: with `named`
 * every message carries one, a message of the agent that of the message it answers, and else none does.
 */
function thread({ named = true, ruleFrom = 0 } = {}) {
  const messages: ThreadEvalMessage[] = [];
  const dispatches = new Map<number, DispatchedReplyRecord>();
  const cardMarks: CardMark[] = [];
  const asked = new Map<string, string>();
  let minutes = 0;
  let run = 'run-0';
  const now = () => new Date(Date.UTC(2026, 11, 24, 6) + (minutes += 1) * 60_000).toISOString();
  const say = (role: 'user' | 'assistant', createdBy: string, text: string, runId: string, id = `m-${messages.length}`) => {
    messages.push({ message_id: id, role, created_by: createdBy, created_at: now(), text, run_id: named ? runId : null });
    return id;
  };
  const turn = (createdBy: string, text: string, id?: string) => {
    run = `run-${messages.length}`;
    say('user', createdBy, text, run, id);
    return run;
  };
  const mark = (ask: string, open: boolean) => {
    const { message_id: askMessageId, text, created_at } = messages.find((m) => m.message_id === asked.get(ask))!;
    const { fingerprint } = readClosingAsk('th', 'th', text!, parseClosingBlock(text!, created_at)!);
    cardMarks.push({ fingerprint, askMessageId, at: now(), open });
  };
  const t = {
    /** The agent asks this, in a turn of its own unless `in` names one. */
    asks(ask: string, { byDefault = 'none', state = 'NEEDS YOU', in: runId = '' } = {}) {
      if (!runId) turn('agent', 'Go on.');
      asked.set(ask, say('assistant', 'agent', `Here is where it stands.\n\n${block(state, ask, byDefault)}`, runId || run));
      return runId || run;
    },
    fails(ask = 'none') {
      turn('agent', 'Go on.');
      asked.set('failure', say('assistant', 'agent', `The import stopped.\n\n${block('FAILED', ask)}`, run));
    },
    /** The person answers on the card, which closes, or asks something back there, and it stays open. */
    card(ask: string, words: string, { closes = true } = {}) {
      if (closes) mark(ask, false);
      dispatches.set(messages.length, { cardId: ask, askMessageId: asked.get(ask), messageHash: '', messageId: `m-${messages.length}`, createdAtMs: 0 });
      return turn('user', `[Re: ${ask}]\n\n${words}`);
    },
    types: (words: string, id?: string) => turn('user', words, id),
    /** The person answers a question that T3 itself waits on. T3 writes that down as their message, in the run that asked. */
    answersT3: (words: string, kind = 'async-answer') => say('user', 'user', words, run, `${kind}:request-${messages.length}`),
    otherAgent: (words = 'The export is ready.') => turn('agent', words),
    done: (runId = run, words = 'All set.') => { say('assistant', 'agent', `${words}\n\n${block('DONE')}`, runId); },
    says: (words: string, state = 'RUNNING') => { say('assistant', 'agent', `${words}\n\n${block(state)}`, run); },
    progress: (words: string) => { say('assistant', 'agent', words, run); },
    closesCard: (ask: string) => mark(ask, false),
    opensCard: (ask: string) => mark(ask, true),
    read: (from = ruleFrom) => evaluateT3ThreadAsks({ threadId: 'th', messages, dispatches, doneRuleFrom: from, cardMarks }),
    open: (from = ruleFrom) => {
      const names = new Map([...asked].map(([ask, id]) => [id, ask]));
      return t.read(from).unresolvedAsks.map((ask) => names.get(ask.messageId!));
    },
    messages, dispatches, cardMarks,
  };
  return t;
}

/** Whether T3 names the run of each message, as every T3 of today does, or none, as an older one. */
const RUNS = [['with runs named', { named: true }], ['with no run named', { named: false }]] as const;

const three = (given = {}) => {
  const t = thread(given);
  for (const ask of THREE) t.asks(ask);
  return t;
};

describe.each(RUNS)('a DONE closes only what it answers, %s', (_name, given) => {

  it.each<[string, (t: ReturnType<typeof thread>) => void]>([
    ['each DONE follows its answer', (t) => { t.card(VENUE, 'The mill.'); t.done(); t.card(MENU, 'Fish.'); t.done(); }],
    ['the DONEs name what they answer', (t) => {
      t.card(VENUE, 'The mill.'); t.done(undefined, 'The mill is booked for Friday.'); t.card(MENU, 'Fish.'); t.done(undefined, 'Fish it is.');
    }],
    ['both answers come before the first DONE', (t) => {
      const [first, second] = [t.card(VENUE, 'The mill.'), t.card(MENU, 'Fish.')];
      t.done(first); t.done(second);
    }],
    ['one DONE answers both, and a later one something else', (t) => {
      t.card(VENUE, 'The mill.'); t.card(MENU, 'Fish.'); t.done(); t.otherAgent(); t.done();
    }],
    ['the first answer is typed in T3 and names its question', (t) => { t.types('Take the mill as the venue.'); t.done(); t.card(MENU, 'Fish.'); t.done(); }],
    ['the second answer is typed in T3 and names its question', (t) => { t.card(VENUE, 'The mill.'); t.done(); t.types('Fish for the dinner menu.'); t.done(); }],
    ['the person closes one card without an answer', (t) => { t.card(VENUE, 'The mill.'); t.closesCard(MENU); t.done(); t.otherAgent(); t.done(); }],
    ['a question back on a card comes in between', (t) => {
      t.card(VENUE, 'The mill.'); t.done(); t.card(LABEL, 'Which red do you mean?', { closes: false }); t.done(); t.card(MENU, 'Fish.'); t.done();
    }],
    ['a question back typed in T3 comes in between', (t) => {
      t.card(VENUE, 'The mill.'); t.done(); t.types('How much is the barn?'); t.done(); t.card(MENU, 'Fish.'); t.done();
    }],
    ['another agent writes in between', (t) => { t.card(VENUE, 'The mill.'); t.done(); t.otherAgent(); t.done(); t.card(MENU, 'Fish.'); t.done(); }],
    ['the agent says it goes on in between', (t) => { t.card(VENUE, 'The mill.'); t.says('Booking it.'); t.card(MENU, 'Fish.'); t.done(); t.otherAgent(); t.done(); }],
  ])('leaves the third question when %s', (_what, happens) => {
    const t = three(given);
    happens(t);
    expect(t.open()).toEqual([LABEL]);
  });

  it('leaves all three after a question back, on a card or in T3', () => {
    for (const ask of ['on the card', 'in T3']) {
      const t = three(given);
      if (ask === 'in T3') t.types('How much is the barn?');
      else t.card(VENUE, 'How much is the barn?', { closes: false });
      t.done();
      expect(t.open(), ask).toEqual(THREE);
    }
  });

  it.each([["What's left?"], ['any updates?'], ['All done?']])('closes them all when it answers %s', (words) => {
    const t = three(given);
    t.types(words); t.done();
    expect(t.open()).toEqual([]);
  });

  it.each([['ping'], ['are you there?'], ['Thanks!']])('closes none when it answers %s', (words) => {
    const t = three(given);
    t.types(words); t.done();
    expect(t.open()).toEqual(THREE);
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
    t.asks(VENUE, { byDefault: 'take the mill at 11:03 PKT' }); t.asks(MENU); t.card(MENU, 'Fish.'); t.done();
    expect(t.open()).toEqual([VENUE]);
  });

  it('closes a failure that asked for nothing once the agent went on by itself, and keeps one that asks', () => {
    for (const [ask, open] of [['none', []], ['Start the import again?', ['failure']]] as const) {
      const t = thread(given);
      t.fails(ask); t.otherAgent('Try it again.'); t.done();
      expect(t.open(), ask).toEqual(open);
    }
  });

  it('closes a question after which the agent went on in the same turn, and no older one', () => {
    const t = thread(given);
    t.asks(VENUE); t.asks(MENU); t.done();
    expect(t.open()).toEqual([VENUE]);
  });
});

describe('words typed in T3', () => {
  it('count for the newest question when they name none, once the agent is done with them', () => {
    const t = three();
    t.types('Go with the second one.');
    expect(t.open()).toEqual(THREE);
    t.done();
    expect(t.open()).toEqual([VENUE, MENU]);
  });

  it('wait for the DONE to them, and not for one to an answer on a card', () => {
    const t = three();
    const answered = t.card(VENUE, 'The mill.');
    const typed = t.types('Make it short, please.');
    t.done(answered);
    expect(t.open()).toEqual([MENU, LABEL]);
    t.done(typed);
    expect(t.open()).toEqual([MENU]);
  });

  it('are dealt with too when the agent says DONE only in a later turn', () => {
    const t = three();
    t.types('Go with the second one.'); t.says('Ordering it.'); t.otherAgent(); t.done();
    expect(t.open()).toEqual([VENUE, MENU]);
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

  it('count for none when they speak of an older question without answering it', () => {
    const t = three();
    t.types('Not the barn.'); t.done();
    expect(t.open()).toEqual(THREE);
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
    t.asks(VENUE); t.otherAgent(); t.done(); t.asks(MENU); t.types('The cheaper one.');
    expect(t.open()).toEqual([VENUE]);
  });

  it.each([
    ['one question', [LABEL], 'Red for the label, and look at the logs.'],
    ['two questions', [VENUE, LABEL], 'Red for the label, and the mill as the venue.'],
  ])('close no newer question when they are for %s that a DONE left open', (_what, older, words) => {
    for (const newer of [[MENU], [MENU, BAND]]) {
      const t = thread();
      for (const ask of older) t.asks(ask);
      t.otherAgent(); t.done();
      for (const ask of newer) t.asks(ask);
      t.types(words);
      t.done();
      expect(t.open()).toEqual([...older, ...newer]);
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
      t.asks(SIGN_IN); t.asks(VENUE); t.otherAgent(); t.done();
      expect(t.open()).toEqual([SIGN_IN, VENUE]);
      t.otherAgent(); confirm(t);
      expect(t.open()).toEqual([VENUE]);
    }
  });

  it('confirm the one sign-in of the talk, whatever other questions a DONE left open', () => {
    for (const older of [[VENUE], [VENUE, MENU]]) {
      const t = thread();
      for (const ask of older) t.asks(ask);
      t.otherAgent(); t.done();
      t.asks(SIGN_IN); t.otherAgent(); t.says('Login complete. I verified the connection.');
      expect(t.open()).toEqual(older);
    }
  });

  it('confirm neither of two sign-ins when they do not say which', () => {
    const t = thread();
    t.asks(SIGN_IN); t.otherAgent(); t.done();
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
    const t = three();
    t.card(VENUE, 'The mill.'); t.closesCard(MENU); t.types('Yes, go ahead.');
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
    const t = three();
    t.card(VENUE, 'The mill.'); t.done(); t.otherAgent(); t.done();
    const start = Date.parse(t.messages.at(-1)!.created_at) + 1;
    expect(t.open()).toEqual([MENU, LABEL]);
    expect(t.open(start)).toEqual([]);
    t.asks(VENUE); t.asks(MENU); t.card(MENU, 'Fish.'); t.done(); t.otherAgent(); t.done();
    expect(t.open(start)).toEqual([VENUE]);
  });
});
