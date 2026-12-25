import type { T3Drafts } from '@dusk/shared/t3-asks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as dispatch from '../actions/t3-dispatch.js';
import { Store } from '../db.js';
import { T3McpClient } from '../services/t3-mcp.js';
import { questionOf } from '../t3-host/questions.js';
import type { InboxCard } from '../types.js';
import {
  anotherMachine, at, cleanUp, database, dusk, later, listed, ownHistory, said, signUp, type Machine, type Respond,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const COLOUR = { id: 'colour', header: 'Header', question: 'Which colour should the header have?', options: [
  { label: 'Blue', description: 'As on the old page' }, { label: 'Green', description: 'As in the logo' }] };
const PARTS = { id: 'parts', header: 'Pages', question: 'Which pages get it?', multiSelect: true, options: [
  { label: 'Start', description: '' }, { label: 'Prices', description: '', value: 'pricing' }, { label: 'Team', description: '' }] };
const WORDS = { id: 'words', header: '', question: 'What should the button say?', options: [] };
const own = (text: string) => ({ picks: [], own: text });
const picks = (...places: number[]) => ({ picks: places, own: null });
const SECRET = 'sk-ant-api03-' + 'a1B2c3D4'.repeat(6);
/** One that only the history reader takes for a secret, by how its letters look. */
const UNKNOWN = 'q7Zt4Kx9Lm2Vb8Nc5Wd1Rf6Hj3Gs0PyT';

/** A thread whose agent waits for an answer to these questions. */
function asks(t3: Machine, questions: object[] = [COLOUR], request: object = {}) {
  t3.asks(listed('header', 'Website header'), questions, request, [said('header-start', 'user', 'Please begin.', 0)]);
}
const card = async (d: Dusk) => (await d.board())['Website header'];
/** Waits until the thread has a card with the words of its question. */
const shown = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(questionOf(found)).toBeTruthy();
  return found;
}, { timeout: 5000 });
/** Presses the button of the form, as the page does. */
async function press(d: Dusk, on: InboxCard, answers: T3Drafts, change: object = {}) {
  const { requestId, mark } = questionOf(on)!;
  const { status, body } = await d.call('POST', `/cards/${encodeURIComponent(on.id)}/answer`, { requestId, mark, answers, ...change });
  return { status, error: body.error as string | undefined, mayHaveArrived: body.mayHaveArrived as boolean | undefined };
}
/** What Dusk keeps of the answers that set out. */
const noted = (d: Dusk) => d.store.db.prepare('SELECT command_id AS id, drafts_json AS typed, answers FROM t3_answers').all() as { id: string; typed: string; answers: string }[];
/** Waits until the card is closed, and returns why, and what it says was answered. */
const closed = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(found.status).toBe('done');
  return { note: found.resolutionNote, told: questionOf(found)?.told };
}, { timeout: 5000 });
const online = (d: Dusk) => vi.waitFor(async () => expect((await d.feed()).environments[0].status).toBe('online'), { timeout: 8000 });
/** The person closes the card without an answer. */
const closeByHand = (d: Dusk, on: InboxCard) => d.call('POST', `/cards/${encodeURIComponent(on.id)}/status`, { status: 'done' });

describe('A question that T3 waits on, over the link', () => {
  it('shows in the agent\'s words with every choice, and its alert names it', async () => {
    const t3 = await anotherMachine();
    asks(t3, [COLOUR, PARTS]);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(found).toMatchObject({ kind: 'decision', status: 'open', title: 'Website header: Which colour should the header have?',
      summary: 'Which colour should the header have?' });
    expect(questionOf(found)).toMatchObject({ requestId: 'request-header', questions: [
      { id: 'colour', header: 'Header', question: COLOUR.question, options: [{ label: 'Blue', description: 'As on the old page' }, { label: 'Green' }] },
      { id: 'parts', multiSelect: true, options: [{ label: 'Start' }, { label: 'Prices', value: 'pricing' }, { label: 'Team' }] },
    ] });
    // The words are in the text of the card too, where a search finds them.
    expect(found.body).toContain('- Green: As in the logo');
    await vi.waitFor(() => expect(d.alerts).toEqual([found.id]));
    expect(JSON.stringify(found)).not.toMatch(/Input requested/);
  });

  it('sends all answers with one press, as T3\'s own page does, and says what was sent', async () => {
    const t3 = await anotherMachine();
    asks(t3, [COLOUR, PARTS, WORDS]);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(await press(d, found, { colour: picks(1), parts: picks(0, 1), words: own('  Buy now ') })).toMatchObject({ status: 200 });
    expect(t3.state.responds).toEqual([{ type: 'runtime-request.respond', commandId: expect.any(String), threadId: 'header', requestId: 'request-header',
      answers: { colour: 'Green', parts: ['Start', 'pricing'], words: 'Buy now' } }]);
    expect(await closed(d)).toEqual({ note: 'Green, Start, Prices, Buy now', told: [
      { question: COLOUR.question, answer: ['Green'] }, { question: PARTS.question, answer: ['Start', 'Prices'] }, { question: WORDS.question, answer: ['Buy now'] }] });
    // What T3 says of it afterwards changes nothing.
    await later();
    expect((await card(d)).resolutionNote).toBe('Green, Start, Prices, Buy now');
    expect(await press(d, found, { colour: picks(0), parts: picks(0), words: own('Buy') })).toMatchObject({ status: 409, error: 'This was already answered.' });
    expect(t3.state.responds).toHaveLength(1);
  });

  it('sends nothing while a question still needs an answer', async () => {
    const t3 = await anotherMachine();
    asks(t3, [COLOUR, WORDS]);
    const d = await dusk(t3);
    const found = await shown(d);
    const lacking: T3Drafts[] = [{ colour: picks(1) }, { colour: picks(7), words: own('Buy') }, { colour: picks(1), words: own('   ') }];
    for (const answers of lacking) {
      expect(await press(d, found, answers)).toMatchObject({ status: 400 });
    }
    expect(t3.state.responds).toEqual([]);
    expect((await card(d)).status).toBe('open');
  });

  it('sends nothing when the agent asks something else by now, and shows that', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    // T3 asks again under the same ID, and its news of that is still on the way.
    t3.rewords('header', [{ ...COLOUR, options: [COLOUR.options[1], COLOUR.options[0]] }]);
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409, error: 'The agent changed what it asks. Read it again, then answer.' });
    expect(t3.state.responds).toEqual([]);
    await vi.waitFor(async () => expect(questionOf(await card(d))!.questions[0].options.map(({ label }) => label)).toEqual(['Green', 'Blue']));
    // A page that still shows the words from before sends nothing either.
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409 });
    expect(await press(d, await card(d), { colour: picks(0) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([{ colour: 'Green' }]);
  });

  it('has every word of a long question on its card, and the start of it in the list and in an alert', async () => {
    const t3 = await anotherMachine();
    const question = `Which of **these**?\n\n- \`site.css\`\n- the old one\n\n${'More about the header. '.repeat(400)}`;
    asks(t3, [{ ...COLOUR, question }]);
    const found = await shown(await dusk(t3));
    expect(questionOf(found)!.questions[0].question).toBe(question);
    // As it was written, so that the list draws code as code. An alert has the words alone.
    expect(found.summary).toBe(`${question.slice(0, 299)}\u2026`);
  });

  it('says that it cannot show the words once the agent changed them to such, in place of the ones from before', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.rewords('header', [{ ...COLOUR, options: [{ label: 'Blue', description: 7 }] }]);
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409 });
    await vi.waitFor(async () => expect(await card(d)).toMatchObject({ id: found.id, status: 'open', summary: 'The agent asks something in T3' }));
    expect(questionOf(await card(d))).toBeNull();
    expect(t3.state.responds).toEqual([]);
  });

  it('never sends an answer to another request than the one on the screen', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(await press(d, found, { colour: picks(0) }, { requestId: 'request-other' })).toMatchObject({ status: 409 });
    // The thread waits on another question by now, in the very same words.
    t3.closes('header', 'request-header', { status: 'cancelled' });
    asks(t3, [COLOUR], { id: 'request-next' });
    t3.send(t3.updated(t3.rows.get('header')!));
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409 });
    expect(t3.state.responds).toEqual([]);
  });

  it('sends nothing when it was answered in T3 first, and says what was answered', async () => {
    const t3 = await anotherMachine();
    asks(t3, [COLOUR, PARTS]);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.closes('header', 'request-header', { status: 'resolved', answers: { colour: 'Blue', parts: { answers: ['Team'] } } });
    expect(await press(d, found, { colour: picks(1), parts: picks(0) })).toMatchObject({ status: 409, error: 'This was already answered in T3.' });
    expect(t3.state.responds).toEqual([]);
    expect(await closed(d)).toEqual({ note: 'answered_in_t3', told: [{ question: COLOUR.question, answer: ['Blue'] }, { question: PARTS.question, answer: ['Team'] }] });
  });

  it.each([
    ['cancelled', 't3_request_cancelled', 'The agent was stopped before it got an answer.'],
    ['expired', 't3_request_expired', 'The agent\'s session ended before it got an answer.'],
  ] as const)('closes and says why when it was %s', async (status, note, words) => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.closes('header', 'request-header', { status });
    expect(await closed(d)).toEqual({ note, told: [] });
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409, error: words });
    expect(t3.state.responds).toEqual([]);
  });

  it('says how it ended when that happened while the machine was away', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    await shown(d);
    t3.state.away = true;
    t3.drop();
    await later();
    t3.closes('header', 'request-header', { status: 'resolved', answers: { colour: 'Green' } });
    t3.state.away = false;
    await d.environments.checkLocal();
    expect(await vi.waitFor(async () => {
      const end = await closed(d);
      expect(end.note).toBe('answered_in_t3');
      return end.told;
    }, { timeout: 8000 })).toEqual([{ question: COLOUR.question, answer: ['Green'] }]);
  }, 20_000);

  it('shows what T3 has when the agent changed its words right before T3 took the answer', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    const footer = { ...COLOUR, question: 'Which colour should the footer have?' };
    t3.state.refuses = () => {
      t3.rewords('header', [footer]);
      t3.live('header', 'turn-item.updated', { id: 'item-request-header', type: 'user_input_request', requestId: 'request-header', questions: [footer], status: 'waiting' });
      return null;
    };
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 200 });
    expect((await closed(d)).told).toEqual([{ question: footer.question, answer: ['Green'] }]);
  });

  // T3 does so for an approval whose agent goes on to its next step, under the ID of the one before.
  it.each([
    ['it was answered', COLOUR, picks(1), { colour: 'Green' }, 'Green'],
    ['it went out without an answer', { ...COLOUR, required: false }, picks(), {}, 'answered_in_dusk'],
  ])('comes back when T3 waits for it once more under the same ID after %s', async (_after, question, chosen, sent, note) => {
    const t3 = await anotherMachine();
    asks(t3, [question]);
    const d = await dusk(t3);
    expect(await press(d, await shown(d), { colour: chosen })).toMatchObject({ status: 200 });
    expect((await closed(d)).note).toBe(note);
    await later();
    // The yes of T3 can come before its news, and then only the answer closed the card.
    d.store.db.prepare("UPDATE cards SET metadata_json = json_remove(metadata_json, '$.closedByThread')").run();
    asks(t3, [question]);
    t3.live('header', 'runtime-request.updated', t3.rows.get('header')!.pendingRuntimeRequest as object);
    t3.live('header', 'turn-item.updated', { id: 'item-request-header', threadId: 'header', type: 'user_input_request', requestId: 'request-header', questions: [question], status: 'waiting' });
    const again = await vi.waitFor(async () => {
      const one = await card(d);
      expect(one.status).toBe('open');
      return one;
    }, { timeout: 5000 });
    expect(questionOf(again)!.told).toBeUndefined();
    expect(await press(d, again, { colour: picks(0) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([sent, { colour: 'Blue' }]);
    expect((await closed(d)).note).toBe('Blue');
  }, 20_000);

  it('shows the alert only with the words, and says that it cannot show others', async () => {
    const t3 = await anotherMachine();
    asks(t3, [{ ...COLOUR, options: [{ label: 'Blue', description: 7 }] }]);
    const d = await dusk(t3);
    const found = await vi.waitFor(async () => {
      const one = await card(d);
      expect(one?.status).toBe('open');
      return one;
    }, { timeout: 9000 });
    expect(found.summary).toBe('The agent asks something in T3');
    expect(questionOf(found)).toBeNull();
    expect((await d.call('POST', `/cards/${encodeURIComponent(found.id)}/answer`, { requestId: 'request-header', mark: '0'.repeat(64), answers: {} })).status).toBe(404);
    expect((await d.answer('header', 'Blue'))[0]).toBe(409);
    expect(t3.state.responds).toEqual([]);
  }, 20_000);
});

describe('An answer to a question whose fate is not known', () => {
  /** The connection breaks once T3 has the answer, or before. */
  async function lost(t3: Machine, arrives: boolean) {
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    if (arrives) t3.state.says = null;
    else t3.state.loses = true;
    const first = await press(d, found, { colour: picks(1) });
    Object.assign(t3.state, { loses: false, says: Promise.resolve() });
    return { d, found, first };
  }

  it('is said on every page, and only the same answer goes out again, which T3 takes once', async () => {
    const t3 = await anotherMachine();
    const { d, found, first } = await lost(t3, false);
    expect(first).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(questionOf(await card(d))!.tried).toEqual({ colour: picks(1) });
    await online(d);
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409,
      error: 'Another answer to this may have arrived already. Only that one can be sent again.' });
    expect(t3.state.responds).toEqual([]);
    const [{ id }] = noted(d);
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ commandId, answers }) => [commandId, answers])).toEqual([[id, { colour: 'Green' }]]);
    expect(await closed(d)).toMatchObject({ note: 'Green' });
    expect(questionOf(await card(d))!.tried).toBeUndefined();
  }, 20_000);

  it('closes the card as answered from here when T3 has it after all', async () => {
    const t3 = await anotherMachine();
    const { d, first } = await lost(t3, true);
    expect(first).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(t3.state.responds).toHaveLength(1);
    expect(await vi.waitFor(() => closed(d), { timeout: 8000 })).toEqual({ note: 'answered_in_dusk', told: [{ question: COLOUR.question, answer: ['Green'] }] });
  }, 20_000);

  /** T3 takes an answer, and the connection breaks before a word of that gets through. Then T3 asks the same again under the same ID. */
  async function takenAndAskedAgain(t3: Machine) {
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.refuses = () => { t3.sendSlowly(2, t3.updated(t3.rows.get('header')!)); return null; };
    t3.state.says = null;
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 503, mayHaveArrived: true });
    asks(t3);
    Object.assign(t3.state, { refuses: null, says: Promise.resolve() });
    await online(d);
    return { d, found };
  }

  it('does not count for the same question that T3 asks again, although T3 takes its ID once more', async () => {
    const t3 = await anotherMachine();
    const { d, found } = await takenAndAskedAgain(t3);
    expect(questionOf(await card(d))!.tried).toEqual({ colour: picks(1) });
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 409, mayHaveArrived: undefined,
      error: 'T3 took this answer before and now asks the same again. Send it once more to answer that.' });
    const open = await card(d);
    expect(open.status).toBe('open');
    expect(questionOf(open)!.tried).toBeUndefined();
    expect(t3.rows.get('header')!.pendingRuntimeRequest).toMatchObject({ status: 'pending' });
    // From here on the card takes any answer, under an ID of its own.
    expect(await press(d, open, { colour: picks(0) })).toMatchObject({ status: 200 });
    const [first, again, next] = t3.state.responds;
    expect([again.commandId, next.commandId === first.commandId, next.answers]).toEqual([first.commandId, false, { colour: 'Blue' }]);
    expect((await closed(d)).told).toEqual([{ question: COLOUR.question, answer: ['Blue'] }]);
  }, 20_000);

  it('stays in doubt when T3 takes its ID once more and does not say then whether it still waits', async () => {
    const t3 = await anotherMachine();
    const { d, found } = await takenAndAskedAgain(t3);
    t3.state.afterRead = () => { t3.state.failReads = 1; };
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 503, mayHaveArrived: true,
      error: 'T3 did not answer, so it is not known whether your answer arrived.' });
    expect((await card(d)).status).toBe('open');
    expect(questionOf(await card(d))!.tried).toEqual({ colour: picks(1) });
  }, 20_000);

  it('is not in doubt once T3 refuses it, so another answer can go out', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.refuses = 'Provider session session-1 was not found.';
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 409, mayHaveArrived: undefined,
      error: 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.' });
    expect(questionOf(await card(d))!.tried).toBeUndefined();
    t3.state.refuses = null;
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 200 });
    expect(new Set(t3.state.responds.map(({ commandId }: Respond) => commandId)).size).toBe(2);
  });

  it.each([
    ['and has it', 'after', { status: 200, error: undefined, mayHaveArrived: undefined }],
    ['and still waits', 'before', { status: 409, mayHaveArrived: undefined,
      error: 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.' }],
  ] as const)('goes by what T3 says of the question when T3 breaks off without a reason %s', async (_how, breaksOff, outcome) => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.breaksOff = breaksOff;
    expect(await press(d, found, { colour: picks(1) })).toEqual(outcome);
    t3.state.breaksOff = null;
    if (breaksOff === 'after') return expect(await closed(d)).toEqual({ note: 'Green', told: [{ question: COLOUR.question, answer: ['Green'] }] });
    expect(questionOf(await card(d))!.tried).toBeUndefined();
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 200 });
    expect((await closed(d)).told).toEqual([{ question: COLOUR.question, answer: ['Blue'] }]);
  });

  it('is in doubt when T3 breaks off without a reason and cannot be asked again, until T3 says what it has', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.breaksOff = 'before';
    t3.state.afterRead = () => { t3.state.failReads = 1; };
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 503, mayHaveArrived: true,
      error: 'T3 did not answer, so it is not known whether your answer arrived.' });
    expect(questionOf(await card(d))!.tried).toEqual({ colour: picks(1) });
    Object.assign(t3.state, { breaksOff: null, afterRead: () => {}, failReads: 0 });
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409,
      error: 'Another answer to this may have arrived already. Only that one can be sent again.' });
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 200 });
    const [first, again] = t3.state.responds;
    expect([t3.state.responds.length, again.commandId, again.answers]).toEqual([2, first.commandId, { colour: 'Green' }]);
  });

  it('is told from an answer that somebody gave in T3 meanwhile', async () => {
    const t3 = await anotherMachine();
    const { d, found } = await lost(t3, false);
    // Before it hears of the thread again, Dusk learns only that nothing waits there any more.
    await vi.waitFor(() => expect(t3.state.subscribed.filter((id) => id === 'header')).toHaveLength(2), { timeout: 8000 });
    t3.closes('header', 'request-header', { status: 'resolved', answers: { colour: 'Blue' } });
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 409, error: 'This was already answered in T3.' });
    expect(await closed(d)).toEqual({ note: 'answered_in_t3', told: [{ question: COLOUR.question, answer: ['Blue'] }] });
  }, 20_000);

  it('counts as arrived when T3 refuses its second try because it has that very answer by then', async () => {
    const t3 = await anotherMachine();
    const { d, found } = await lost(t3, false);
    await online(d);
    t3.state.refuses = () => {
      t3.closes('header', 'request-header', { status: 'resolved', answers: { colour: 'Green' } });
      return 'Runtime request request-header is resolved.';
    };
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 200, error: undefined, mayHaveArrived: undefined });
    expect((await closed(d)).told).toEqual([{ question: COLOUR.question, answer: ['Green'] }]);
  }, 20_000);

  it('did not count when T3 waits for an answer to other words by now, so the card is free for one to these', async () => {
    const t3 = await anotherMachine();
    const { d, found } = await lost(t3, false);
    const [{ id }] = noted(d);
    await online(d);
    t3.rewords('header', [{ ...COLOUR, question: 'Which colour should the footer have?' }]);
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 409, error: 'The agent changed what it asks. Read it again, then answer.' });
    const now = await vi.waitFor(async () => {
      const one = await card(d);
      expect(questionOf(one)!.questions[0].question).toBe('Which colour should the footer have?');
      return one;
    }, { timeout: 5000 });
    expect(now.status).toBe('open');
    expect(questionOf(now)!.tried).toBeUndefined();
    expect(await press(d, now, { colour: picks(0) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([{ colour: 'Blue' }]);
    expect(t3.state.responds[0].commandId).not.toBe(id);
    expect((await closed(d)).told).toEqual([{ question: 'Which colour should the footer have?', answer: ['Blue'] }]);
  }, 20_000);
});

describe('What a person typed for an answer', () => {
  const typed = { words: own(`Use ${SECRET}`) };
  const forgotten = [{ id: expect.any(String), typed: 'null', answers: expect.stringMatching(/^[0-9a-f]{64}$/) }];
  const everywhere = (d: Dusk) => JSON.stringify(d.store.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '%fts%'").all()
    .map(({ name }) => d.store.db.prepare(`SELECT * FROM "${name}"`).all()));

  it('is not kept once T3 took it, and what is told of it hides tokens', async () => {
    const t3 = await anotherMachine();
    asks(t3, [WORDS]);
    const d = await dusk(t3);
    expect(await press(d, await shown(d), typed)).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([{ words: `Use ${SECRET}` }]);
    expect(noted(d)).toEqual(forgotten);
    expect((await closed(d)).told).toEqual([{ question: WORDS.question, answer: ['Use [masked:token]'] }]);
    expect(everywhere(d)).not.toContain(SECRET);
  });

  it('is kept while nobody knows whether it arrived, and not after T3 says so', async () => {
    const t3 = await anotherMachine();
    asks(t3, [WORDS]);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.loses = true;
    expect(await press(d, found, typed)).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(noted(d)).toMatchObject([{ typed: JSON.stringify(typed) }]);
    t3.state.loses = false;
    await online(d);
    t3.closes('header', 'request-header', { status: 'resolved', answers: { words: `Use ${SECRET}` } });
    expect((await closed(d)).note).toBe('answered_in_dusk');
    expect(noted(d)).toEqual(forgotten);
    expect(everywhere(d)).not.toContain(SECRET);
  }, 20_000);

  it.each([
    ['T3 is done with a question whose card the person closed', async (d: Dusk, t3: Machine, on: InboxCard) => {
      expect((await closeByHand(d, on)).status).toBe(200);
      t3.closes('header', 'request-header', { status: 'cancelled' });
    }],
    ['T3 says that its thread is gone', async (_d: Dusk, t3: Machine) => {
      t3.rows.delete('header');
      t3.send({ kind: 'thread.removed', sequence: ++t3.state.sequence, location: 'active', threadId: 'header' });
    }],
    ['T3 comes back without its thread', async (_d: Dusk, t3: Machine) => {
      t3.rows.delete('header');
      t3.drop();
    }],
  ])('is not kept once %s', async (_when, ends) => {
    const t3 = await anotherMachine();
    asks(t3, [WORDS]);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.loses = true;
    expect(await press(d, found, typed)).toMatchObject({ status: 503, mayHaveArrived: true });
    t3.state.loses = false;
    await online(d);
    await ends(d, t3, found);
    await vi.waitFor(() => expect(noted(d)).toEqual(forgotten), { timeout: 8000 });
    expect(everywhere(d)).not.toContain(SECRET);
  }, 20_000);

  it('is not kept once this computer is taken out of Connections, where only the link hears how it ends', async () => {
    const history = ownHistory('studio');
    history.breaks();
    const t3 = await anotherMachine('studio', 'Studio');
    asks(t3, [WORDS]);
    const d = await dusk(t3, database(), history.config);
    const found = await shown(d);
    // The store names a thread of this computer without its machine, whoever filed the card.
    expect(d.store.getCardById(found.id)!.threadId).toBe('header');
    t3.state.loses = true;
    expect(await press(d, found, typed)).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(noted(d)).toMatchObject([{ typed: JSON.stringify(typed) }]);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(noted(d)).toEqual(forgotten);
    expect((await closed(d)).note).toBe('machine_removed');
    expect(everywhere(d)).not.toContain(SECRET);
  }, 20_000);

  it('goes nowhere while it still holds what stands for a hidden token', async () => {
    const t3 = await anotherMachine();
    asks(t3, [{ ...WORDS, initialAnswer: `Use ${SECRET}` }]);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(questionOf(found)!.questions[0].initialAnswer).toBe('Use [masked:token]');
    expect(await press(d, found, { words: own('Use [masked:token] twice') })).toEqual({ status: 400, mayHaveArrived: undefined,
      error: 'Your answer says [masked:token], which stands for something that is hidden here. Write it out, or answer in T3.' });
    expect(t3.state.responds).toEqual([]);
    // What the agent began with goes back as the agent wrote it.
    expect(await press(d, found, { words: own('Use [masked:token]') })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([{ words: `Use ${SECRET}` }]);
  });
});

describe('A question of a machine that takes no answer now', () => {
  it('stays open while the machine is asleep, and nothing goes out by itself later', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    t3.state.away = true;
    t3.drop();
    await later();
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 503, mayHaveArrived: undefined, error: expect.stringContaining('Studio') });
    expect(questionOf(await card(d))!.tried).toBeUndefined();
    expect((await card(d)).status).toBe('open');
    t3.state.away = false;
    await online(d);
    await later();
    expect(t3.state.responds).toEqual([]);
  }, 20_000);

  it('says so when the pairing may only read', async () => {
    const t3 = await anotherMachine();
    t3.session.scopes = ['orchestration:read'];
    asks(t3);
    const d = await dusk(t3);
    const found = await shown(d);
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 403 });
    expect(t3.state.responds).toEqual([]);
  });

  it('takes none when T3 says that the agent\'s session ended', async () => {
    const t3 = await anotherMachine();
    asks(t3, [COLOUR], { responseCapability: { type: 'not_resumable', reason: 'Provider session ended.' } });
    const d = await dusk(t3);
    expect(await press(d, await shown(d), { colour: picks(1) })).toMatchObject({ status: 409, error: 'The agent\'s session has ended, so it takes no answer any more.' });
    expect(t3.state.responds).toEqual([]);
  });
});

describe('A question whose card a person closed in the version before', () => {
  /** Leaves the card and what is known of the ask as that version wrote them. */
  const asBefore = async (d: Dusk, dbPath: string, line: string, body?: string) => {
    expect((await closeByHand(d, await shown(d))).status).toBe(200);
    await d.close();
    const { db } = new Store(dbPath);
    db.prepare("UPDATE cards SET summary = ?, body = coalesce(?, body), metadata_json = json_remove(metadata_json, '$.t3Question')").run(line, body ?? null);
    db.prepare("UPDATE environment_asks SET content_json = json_set(json_remove(content_json, '$.question'), '$.summary', ?, '$.body', ?)").run(line, line);
    db.close();
  };

  it('stays closed after the update on a linked machine, whose questions had no words until then', async () => {
    const t3 = await anotherMachine();
    asks(t3);
    const dbPath = database();
    await asBefore(await dusk(t3, dbPath), dbPath, 'Input requested in T3', 'Input requested in T3');
    const d = await dusk(null, dbPath);
    await online(d);
    await later();
    await d.sync.syncNow();
    // It has the words by now.
    expect(await shown(d)).toMatchObject({ status: 'done', resolutionNote: null });
    expect(d.alerts).toEqual([]);
  }, 20_000);

  it('stays closed after the update on this computer, although the line in the list is shorter now', async () => {
    const history = ownHistory();
    const question = `Which of these?\n\n${'More about the header. '.repeat(20)}`;
    history.hold(listed('header', 'Website header'), [said('header-start', 'user', 'Please begin.', 0)]);
    history.asks('header', 'request-1', [{ ...COLOUR, question }]);
    const dbPath = signUp(database());
    const before = await dusk(null, dbPath, history.config);
    await before.sync.syncNow();
    await vi.waitFor(() => expect(before.alerts).toHaveLength(1));
    await asBefore(before, dbPath, question.trim());
    const d = await dusk(null, dbPath, history.config);
    await d.sync.syncNow();
    // It has the words by now.
    expect(await shown(d)).toMatchObject({ status: 'done', resolutionNote: null });
    expect(d.alerts).toEqual([]);
  });
});

describe('An approval that nobody gave', () => {
  /** A thread whose agent wants to run a command and waits for a yes. */
  function wants(t3: Machine) {
    const pending = { id: 'request-header', kind: 'permission', status: 'pending', createdAt: at(1),
      responseCapability: { type: 'live', providerSessionId: 'session-1' } };
    t3.hold(listed('header', 'Website header', { status: 'waiting', activeRunId: 'run:header:1', pendingRuntimeRequest: pending }),
      [said('header-start', 'user', 'Please begin.', 0)], [pending]);
  }

  it('is never told as one when T3 cancels it, as when that machine starts again', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await card(d))?.status).toBe('open'), { timeout: 5000 });
    t3.state.away = true;
    t3.drop();
    await later();
    expect((await card(d)).status).toBe('open');
    t3.closes('header', 'request-header', { status: 'cancelled' });
    t3.rows.set('header', { ...t3.rows.get('header')!, status: 'cancelled', activeRunId: null });
    t3.state.away = false;
    await d.environments.checkLocal();
    // Its list only stops naming the request, so one look says how that came.
    await vi.waitFor(async () => expect((await closed(d)).note).toBe('t3_request_cancelled'), { timeout: 8000 });
  }, 20_000);

  it('comes back when T3 waits for it once more under the same ID after the connection was away', async () => {
    const t3 = await anotherMachine();
    wants(t3);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await card(d))?.status).toBe('open'), { timeout: 5000 });
    t3.closes('header', 'request-header', { status: 'resolved' });
    expect((await closed(d)).note).toBe('t3_request_completed');
    // Nothing is sent of the next step, so only the list of the new connection names it.
    wants(t3);
    t3.drop();
    await vi.waitFor(async () => expect((await card(d)).status).toBe('open'), { timeout: 8000 });
  }, 20_000);

  it.each([['cancelled', 't3_request_cancelled'], ['expired', 't3_request_expired'], ['resolved', 't3_request_completed']] as const)(
    'closes with what T3 says of it, and not as answered, when it was %s', async (status, note) => {
      const t3 = await anotherMachine();
      wants(t3);
      const d = await dusk(t3);
      await vi.waitFor(async () => expect((await card(d))?.status).toBe('open'), { timeout: 5000 });
      t3.closes('header', 'request-header', { status });
      expect((await closed(d)).note).toBe(note);
    });
});

describe('A question on this computer', () => {
  type Action = 'list' | 'read' | 'respond';
  /** T3 does not let its tool do that, as for a thread with full access. */
  const DENIED = { ok: false, rejected: true, runtimeModeEscalationDenied: true, error: 'T3 denied the requested runtime mode.' };
  const SILENT = { ok: false, unavailable: true, timedOut: true, error: 'T3 MCP connection failed' };
  const SIGNED_OUT = { ok: false, unavailable: true, rejected: true, error: 'T3 MCP authentication rejected' };
  /** T3's own tool on this computer. It knows `real` words where the history reader hides something. */
  function here(history: ReturnType<typeof ownHistory>, real?: object[]) {
    const calls: Record<string, unknown>[] = [];
    const tool = {
      answers: (_answers: Record<string, unknown>): object => ({ ok: true, data: { sequence: 3 } }),
      /** What T3 says to a call in place of what it asks for. */
      instead: {} as Partial<Record<Action, object>>,
    };
    vi.spyOn(T3McpClient.prototype, 'callTool').mockImplementation(async (_name, args) => {
      calls.push(args);
      const { action, threadId, requestId, answers } = args as { action: Action; threadId: string; requestId: string; answers: Record<string, unknown> };
      if (tool.instead[action]) return tool.instead[action] as never;
      if (action === 'list') return { ok: true, data: { threadId, requestIds: history.open(threadId) } } as never;
      if (action === 'read') return { ok: true, data: { threadId, requestId, questions: real ?? history.questions(requestId) } } as never;
      return tool.answers(answers) as never;
    });
    const responds = () => calls.filter(({ action }) => action === 'respond').map(({ answers }) => answers);
    return { tool, responds };
  }
  async function asked(questions: object[] = [COLOUR], real?: object[]) {
    const history = ownHistory();
    history.hold(listed('header', 'Website header'), [said('header-start', 'user', 'Please begin.', 0)]);
    history.asks('header', 'request-1', questions);
    const t3 = here(history, real);
    t3.tool.answers = (answers) => { history.answered('request-1', answers); return { ok: true, data: { sequence: 3 } }; };
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    return { history, d, t3, found: await shown(d) };
  }

  it('is answered through T3\'s own tool, with every answer as T3\'s page would send it', async () => {
    const { d, t3, found } = await asked([COLOUR, PARTS, WORDS]);
    expect(found).toMatchObject({ title: 'Website header: Which colour should the header have?', status: 'open' });
    expect(await press(d, found, { colour: picks(1), parts: picks(0, 1), words: own('Buy now') })).toMatchObject({ status: 200 });
    expect(t3.responds()).toEqual([{ colour: 'Green', parts: ['Start', 'pricing'], words: 'Buy now' }]);
    const told = [{ question: COLOUR.question, answer: ['Green'] }, { question: PARTS.question, answer: ['Start', 'Prices'] }, { question: WORDS.question, answer: ['Buy now'] }];
    expect(await closed(d)).toEqual({ note: 'Green, Start, Prices, Buy now', told });
    await d.sync.syncNow();
    expect(await closed(d)).toEqual({ note: 'Green, Start, Prices, Buy now', told });
  });

  it('closes with what was answered in T3, or with how it ended', async () => {
    const { history, d, found } = await asked();
    history.answered('request-1', { colour: 'Blue' });
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 409, error: 'This was already answered in T3.' });
    await d.sync.syncNow();
    expect(await closed(d)).toEqual({ note: 'answered_in_t3', told: [{ question: COLOUR.question, answer: ['Blue'] }] });
  });

  it.each([
    ['asks something else', { question: 'Which colour should the footer have?' }],
    ['explains a choice in other words', { options: [{ label: 'Blue', description: 'As on no page yet' }, COLOUR.options[1]] }],
  ])('sends nothing when the agent %s by now, and shows that', async (_how, change) => {
    const { history, d, t3, found } = await asked();
    const refused = { status: 409, error: 'The agent changed what it asks. Read it again, then answer.' };
    history.asks('header', 'request-1', [{ ...COLOUR, ...change }]);
    expect(await press(d, found, { colour: picks(0) })).toMatchObject(refused);
    await d.sync.syncNow();
    expect(questionOf(await card(d))).toMatchObject({ questions: [change] });
    // A page that still shows the words from before sends nothing either.
    expect(await press(d, found, { colour: picks(0) })).toMatchObject(refused);
    expect(t3.responds()).toEqual([]);
  });

  /** A question that holds a secret in its words, in a choice and in the text that an answer starts with. */
  const holding = (secret: string) => [{ ...COLOUR, question: `Which of these, now that ${secret} is old?`, options: [
    { label: `Use ${secret}`, description: '' }, { label: 'Use none', description: '' }] }, { ...WORDS, initialAnswer: `With ${secret}` }];

  it.each([
    ['a token', '[masked:api-key]', SECRET],
    ['a secret of no known form', '[masked:high-entropy]', UNKNOWN],
  ])('sends the agent its own words where the history reader hides %s, and tells the ones of the card', async (_what, mask, secret) => {
    const { d, t3, found } = await asked(holding(mask), holding(secret));
    expect(questionOf(found)!.questions[0].options[0].label).toBe(`Use ${mask}`);
    expect(await press(d, found, { colour: picks(0), words: own(`With ${mask}`) })).toMatchObject({ status: 200 });
    expect(t3.responds()).toEqual([{ colour: `Use ${secret}`, words: `With ${secret}` }]);
    expect(await closed(d)).toEqual({ note: `Use ${mask}, With ${mask}`, told: [
      { question: `Which of these, now that ${mask} is old?`, answer: [`Use ${mask}`] }, { question: WORDS.question, answer: [`With ${mask}`] }] });
    expect(JSON.stringify([d.store.listCards(), d.store.db.prepare('SELECT * FROM t3_answers').all()])).not.toContain(secret);
  });

  it('sends nothing while a question still needs an answer', async () => {
    const { d, t3, found } = await asked([COLOUR, WORDS]);
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 400, error: 'A question still needs an answer.' });
    expect(t3.responds()).toEqual([]);
  });

  it('offers only the same answer again when T3 did not say whether it took it', async () => {
    const { history, d, t3, found } = await asked();
    t3.tool.answers = () => SILENT;
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(questionOf(await card(d))!.tried).toEqual({ colour: picks(1) });
    t3.tool.answers = (answers) => { history.answered('request-1', answers); return { ok: true, data: { sequence: 3 } }; };
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409, error: expect.stringContaining('Only that one can be sent again.') });
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 200 });
    expect(t3.responds()).toEqual([{ colour: 'Green' }, { colour: 'Green' }]);
  });

  it.each([
    ['T3 still lists it after it took the answer', {}],
    ['T3 took the answer and did not say whether it is done with it', { list: SILENT }],
  ])('stays open while %s, and closes once T3 is done with it', async (_while, instead) => {
    const { history, d, t3, found } = await asked();
    t3.tool.answers = () => ({ ok: true, data: { sequence: 3 } });
    t3.tool.instead = instead;
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 200, error: undefined, mayHaveArrived: undefined });
    const open = await card(d);
    expect(open.status).toBe('open');
    expect(questionOf(open)).toMatchObject({ tried: { colour: picks(1) }, taken: true });
    expect(questionOf(open)!.told).toBeUndefined();
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 409, error: expect.stringContaining('Only that one can be sent again.') });
    history.answered('request-1', { colour: 'Green' });
    await d.sync.syncNow();
    expect(await closed(d)).toEqual({ note: 'answered_in_dusk', told: [{ question: COLOUR.question, answer: ['Green'] }] });
    expect(noted(d)).toMatchObject([{ typed: 'null' }]);
  });

  it.each(['read', 'respond'] as const)('leaves the answer to T3 when its tool refuses to %s, and sends no message in its place', async (step) => {
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const words = (label: string) => [{ ...COLOUR, options: [{ label, description: '' }, { label: 'Use none', description: '' }] }];
    const { d, t3, found } = await asked(words('Use [masked:api-key]'), words(`Use ${SECRET}`));
    const refused = { status: 403, error: 'T3 takes no answer to this from here. Answer it in T3, or connect this device in Connections.', mayHaveArrived: undefined };
    t3.tool.instead = { [step]: DENIED };
    expect(await press(d, found, { colour: picks(0) })).toEqual(refused);
    expect(await card(d)).toMatchObject({ status: 'open' });
    expect(questionOf(await card(d))!.tried).toBeUndefined();
    // The same after an answer whose fate nobody knows: that one stays the only one.
    t3.tool.instead = {};
    t3.tool.answers = () => SILENT;
    expect(await press(d, found, { colour: picks(0) })).toMatchObject({ status: 503, mayHaveArrived: true });
    t3.tool.instead = { [step]: DENIED };
    expect(await press(d, found, { colour: picks(0) })).toEqual(refused);
    expect(await card(d)).toMatchObject({ status: 'open' });
    expect(questionOf(await card(d))).toMatchObject({ tried: { colour: picks(0) } });
    expect(send).not.toHaveBeenCalled();
    for (const answers of t3.responds()) expect(answers).toEqual({ colour: `Use ${SECRET}` });
  });

  it.each([
    ['is off or slow', SILENT, 'T3 does not answer right now, so nothing was sent. Try again in a moment, or answer in T3.'],
    ['lets this device in no more', SIGNED_OUT, 'T3 did not let this device in, so nothing was sent. Connect it in Connections, or answer in T3.'],
    ['is not where its settings say', { ok: false, unavailable: true, unreachable: true, error: 'There is no T3 in that folder.' }, 'There is no T3 in that folder.'],
  ])('says so when T3 %s, and not that T3 takes no answer from here', async (_how, read, error) => {
    const { d, t3, found } = await asked();
    t3.tool.instead = { read };
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 503, error, mayHaveArrived: undefined });
    expect(t3.responds()).toEqual([]);
    expect(questionOf(await card(d))!.tried).toBeUndefined();
  });

  it('does not say that an answer went out when T3 has another one that another page sent', async () => {
    const { history, d, t3, found } = await asked();
    // T3 takes it and does not say so.
    t3.tool.answers = (answers) => { history.answered('request-1', answers); return SILENT; };
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(await press(d, found, { colour: picks(0) })).toEqual({ status: 409, error: 'This was already answered.', mayHaveArrived: undefined });
    expect(t3.responds()).toEqual([{ colour: 'Green' }]);
    await d.sync.syncNow();
    expect(await closed(d)).toEqual({ note: 'answered_in_dusk', told: [{ question: COLOUR.question, answer: ['Green'] }] });
  });

  it('keeps nothing of what a person typed either when T3 asks in words that no card can show, and is done with that', async () => {
    const { history, d, t3, found } = await asked([WORDS]);
    t3.tool.answers = () => SILENT;
    expect(await press(d, found, { words: own(`Use ${SECRET}`) })).toMatchObject({ status: 503, mayHaveArrived: true });
    history.asks('header', 'request-1', [{ ...WORDS, options: [{ label: 'Blue', description: 7 }] }]);
    await d.sync.syncNow();
    expect(questionOf(await card(d))).toBeNull();
    history.answered('request-1', { words: 'Blue' });
    await d.sync.syncNow();
    expect((await card(d)).status).toBe('done');
    expect(noted(d)).toMatchObject([{ typed: 'null' }]);
  });

  it('knows its own answer where the history reader hides a token in it', async () => {
    const { history, d, t3, found } = await asked([WORDS]);
    // T3 takes it and does not say so.
    t3.tool.answers = () => { history.answered('request-1', { words: 'Use [masked:high-entropy]' }); return SILENT; };
    expect(await press(d, found, { words: own(`Use ${SECRET}`) })).toMatchObject({ status: 503, mayHaveArrived: true });
    const told = [{ question: WORDS.question, answer: ['Use [masked:high-entropy]'] }];
    expect(await press(d, found, { words: own(`Use ${SECRET}`) })).toMatchObject({ status: 200 });
    expect(await closed(d)).toMatchObject({ told });
    expect(t3.responds()).toHaveLength(1);
  });

  it.each([
    ['T3 is done with the question', false, (history: ReturnType<typeof ownHistory>) => history.answered('request-1', { words: 'Order' }), 'answered_in_t3'],
    ['its thread is archived', false, (history: ReturnType<typeof ownHistory>) => history.change("UPDATE orchestration_v2_projection_threads SET archived_at = '2026-08-01T10:00:00.000Z'"), 'settled_in_t3'],
    ['T3 has the question no more', false, (history: ReturnType<typeof ownHistory>) => history.change('DELETE FROM orchestration_v2_projection_turn_items'), 't3_request_removed'],
    ['T3 is done with a question whose card the person closed', true, (history: ReturnType<typeof ownHistory>) => history.answered('request-1', { words: 'Order' }), null],
    ['T3 has a question no more whose card the person closed', true, (history: ReturnType<typeof ownHistory>) => history.change('DELETE FROM orchestration_v2_projection_turn_items'), null],
  ])('keeps nothing of what a person typed once %s', async (_when, byHand, ends, note) => {
    const { history, d, t3, found } = await asked([WORDS]);
    t3.tool.answers = () => SILENT;
    const typed = { words: own(`Use ${SECRET}`) };
    expect(await press(d, found, typed)).toMatchObject({ status: 503, mayHaveArrived: true });
    if (byHand) await closeByHand(d, found);
    await d.sync.syncNow();
    expect(noted(d)).toMatchObject([{ typed: JSON.stringify(typed) }]);
    ends(history);
    // T3's record is gone only when two looks in a row do not find it.
    await d.sync.syncNow();
    await d.sync.syncNow();
    expect(noted(d)).toMatchObject([{ typed: 'null' }]);
    expect((await closed(d)).note).toBe(note);
  });

  it('is not answered by a page from before an update, which gets told to load again', async () => {
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread');
    const { d, t3, found } = await asked();
    const error = 'This has a form of its own now. Nothing was sent. Load this page again to answer it.';
    const { questionsHash } = found.metadata.t3RuntimeRequest as { questionsHash: string };
    expect(await d.call('POST', `/cards/${encodeURIComponent(found.id)}/reply`, { message: 'Green', clientRequestId: 'older-1', expectedQuestionsHash: questionsHash }))
      .toMatchObject({ status: 409, body: { error } });
    expect(await d.call('POST', '/threads/header/requests/request-1/respond', { answers: { colour: 'Green' }, expectedQuestionsHash: questionsHash }))
      .toMatchObject({ status: 410, body: { error } });
    expect(send).not.toHaveBeenCalled();
    expect(t3.responds()).toEqual([]);
    expect(await card(d)).toMatchObject({ status: 'open' });
  });

  it('takes an answer to other words after one whose fate is not known', async () => {
    const { history, d, t3, found } = await asked();
    t3.tool.answers = () => SILENT;
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 503, mayHaveArrived: true });
    history.asks('header', 'request-1', [{ ...COLOUR, question: 'Which colour should the footer have?' }]);
    await d.sync.syncNow();
    const now = await card(d);
    expect(questionOf(now)).toMatchObject({ questions: [{ question: 'Which colour should the footer have?' }] });
    expect(questionOf(now)!.tried).toBeUndefined();
    t3.tool.answers = (answers) => { history.answered('request-1', answers); return { ok: true, data: { sequence: 3 } }; };
    expect(await press(d, now, { colour: picks(0) })).toMatchObject({ status: 200 });
    expect(t3.responds()).toEqual([{ colour: 'Green' }, { colour: 'Blue' }]);
  });

  /** This computer is connected with itself, and its history reader works too. */
  async function connected({ scopes = ['orchestration:read', 'orchestration:operate'], reads = [COLOUR], real = reads }:
    { scopes?: string[]; reads?: object[]; real?: object[] } = {}) {
    const history = ownHistory('studio');
    const row = listed('header', 'Website header');
    history.hold(row, [said('header-start', 'user', 'Please begin.', 0)]);
    history.asks('header', 'request-1', reads);
    const t3 = await anotherMachine('studio', 'Studio');
    t3.session.scopes = scopes;
    t3.asks(row, real, { id: 'request-1', createdAt: at(1) }, [said('header-start', 'user', 'Please begin.', 0)]);
    const local = here(history);
    const d = await dusk(t3, database(), history.config);
    await d.sync.syncNow();
    const found = await shown(d);
    expect(found.threadId).toBe('header');
    await online(d);
    return { t3, local, history, d, found };
  }

  it('goes over the link when this computer is connected with itself, whichever of the two filed the card', async () => {
    const { t3, local, d, found } = await connected();
    expect(await press(d, found, { colour: picks(1) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ threadId, requestId, answers }) => [threadId, requestId, answers])).toEqual([['header', 'request-1', { colour: 'Green' }]]);
    expect(local.responds()).toEqual([]);
    expect(await closed(d)).toMatchObject({ note: 'Green' });
  });

  it('tells over the link too what was answered in the words of the card, where the history reader hides more', async () => {
    const mask = '[masked:high-entropy]';
    const { t3, d, found } = await connected({ reads: holding(mask), real: holding(UNKNOWN) });
    expect(questionOf(found)!.questions[0].options[0].label).toBe(`Use ${mask}`);
    expect(await press(d, found, { colour: picks(0), words: own(`With ${mask}`) })).toMatchObject({ status: 200 });
    expect(t3.state.responds.map(({ answers }) => answers)).toEqual([{ colour: `Use ${UNKNOWN}`, words: `With ${UNKNOWN}` }]);
    expect(await closed(d)).toMatchObject({ note: `Use ${mask}, With ${mask}` });
    expect(JSON.stringify(d.store.listCards())).not.toContain(UNKNOWN);
  });

  it('keeps what a person typed for the history reader when this computer is taken out of Connections, and not once that says it is over', async () => {
    const { t3, history, d, found } = await connected({ reads: [WORDS] });
    t3.state.loses = true;
    const typed = { words: own(`Use ${SECRET}`) };
    expect(await press(d, found, typed)).toMatchObject({ status: 503, mayHaveArrived: true });
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await card(d)).toMatchObject({ status: 'open' });
    expect(questionOf(await card(d))!.tried).toEqual(typed);
    history.answered('request-1', { words: 'Use [masked:api-key]' });
    await d.sync.syncNow();
    expect(await closed(d)).toMatchObject({ note: 'answered_in_dusk' });
    expect(noted(d)).toMatchObject([{ typed: 'null' }]);
  }, 20_000);

  it('names what is left to do when T3 takes no answer from here and this computer is connected only to read', async () => {
    const { t3, local, d, found } = await connected({ scopes: ['orchestration:read'] });
    local.tool.instead = { read: DENIED };
    expect(await press(d, found, { colour: picks(1) })).toEqual({ status: 403, mayHaveArrived: undefined,
      error: 'T3 takes no answer to this from here. Answer it in T3, or allow answers in Connections.' });
    expect(t3.state.responds).toEqual([]);
  });
});
