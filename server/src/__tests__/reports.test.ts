import { describe, expect, it } from 'vitest';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { asksAllOf, goesOnWith, planAsk, repeats, talkOf, type Talk, type Turn } from '../collectors/reports.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { hashDecisionItem } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';

const AT = '2026-12-01T08:00:00.000Z';
type Pair = string | [ask: string, defaultAction: string];
type Found = Omit<InboxCard, 'id' | 'updatedAt'>;

/** What an agent's message makes: `found('m1', 'RUNNING', 'Pick the day.', ['Pick the name.', 'The old one.'])`. */
function found(id: string, state: string, ...pairs: Pair[]): Found {
  const lines = pairs.map((pair) => (typeof pair === 'string' ? [pair, 'none'] : pair)).flatMap(([ask, def]) => [`Needs operator: ${ask}`, `Default: ${def}`]);
  const text = [`The import goes on, ${id}.`, '', state, ...lines].join('\n');
  const said = readClosingAsk('thread-1', 'Studio site', text, parseClosingBlock(text, AT)!);
  const card = closingCard(said, {
    threadId: 'thread-1', threadTitle: 'Studio site', threadLink: null, workspace: 'general', text, messageId: id, createdAt: AT, buriedTurns: 0,
  });
  return { ...card, metadata: { closingState: said.state } };
}

const item = (ask: string, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({ ...found('m', 'RUNNING', 'Pick it.').items[0], ask, ...more });
const stored = (card: Found, more: Partial<InboxCard> = {}): InboxCard => ({ ...card, id: `card-${card.askMessageId}`, updatedAt: AT, ...more });
const done = (card: Found, resolutionNote: string | null = 'marked_done_in_inbox') => stored(card, { status: 'done', resolvedAt: AT, resolutionNote });

const agent = (card: Found, runId: string | null = null): Turn => ({ id: card.askMessageId!, at: AT, runId, person: false, asks: card.items });
/** A message that says nothing about questions, or `none` that nothing is needed. */
const other = (id: string, asks: null | [] = null, runId: string | null = null): Turn => ({ id, at: AT, runId, person: false, asks });
const person = (id: string, runId: string | null = null): Turn => ({ id, at: AT, runId, person: true, asks: null });
/** `said`: the place of each answer to a card, by the ID of the card. */
const talk = (turns: Turn[], said: Record<string, number | [sentAt: string, at: number][]> = {}): Talk => ({
  turns,
  said: new Map(Object.entries(said).map(([id, at]) => [id, (typeof at === 'number' ? [[AT, at] as const] : at).map(([sentAt, place]) => ({ sentAt, at: place }))])),
});
/** What a card keeps of the points that were answered on it: `answers('m1', { 0: [LIST, AT] })`. */
const answers = (askMessageId: string, given: Record<number, [item: NeedsOperatorItem, answeredAt: string]>) => ({
  answeredDecisions: {
    askMessageId,
    items: Object.fromEntries(Object.entries(given).map(([i, [one, answeredAt]]) =>
      [i, { choice: 'override', text: 'Yes.', answeredAt, itemHash: hashDecisionItem(one), itemNumber: Number(i) + 1 }])),
    revisions: {},
  },
});
const asks = (plan: { items: NeedsOperatorItem[] }) => plan.items.map((one) => one.ask);

const DAY = 'Pick the day for the Northwind workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the Northwind workshop: Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval, so that we can print it.';
const LOGO = 'Say which logo the summer page gets.';

describe('one question in other words', () => {
  it.each([
    [DAY, DAY_AGAIN],
    [LIST, LIST_AGAIN],
    [LIST, 'The new price list needs your OK before printing.'],
    ['Approve the price list.', 'Approve the price list, so that the printers can start.'],
    ['Say by 14:00 PKT which logo the summer page gets.', 'Say by 15:00 PKT which logo the summer page gets.'],
    ['Should I merge pull request 12?', 'Merge pull request 12.'],
    ['Send the April letter to Dana Reyes?', 'May I send the April letter to Dana?'],
    ['Copy the photos to the new folder?', 'The photos: may I copy them to the new folder?'],
    ['Approve the release.', '**Approve** the release'],
    ['Wähle die Farbe für den Prospekt.', 'Bitte wähle die Farbe für den Prospekt!'],
    ['Sign in to the Paper connector to resume.', 'Please finish signing in to Paper.'],
    ['Sign in to the registry on the laptop.', 'The registry login on the laptop has expired, please renew it.'],
  ])('takes "%s" and "%s" for one', (older, newer) => {
    expect(repeats(item(newer), item(older))).toBe(true);
  });

  it.each([
    ['Approve the March letter.', 'Approve the April letter.'],
    ['Approve the letter to the members.', 'Approve the April letter to the members.'],
    ['Approve the April letter to the members.', 'Approve the May letter to the members.'],
    ['Merge pull request 12.', 'Merge pull request 13.'],
    ['Merge pull request 12 after the backup.', 'Merge pull request 12 and 13 after the backup.'],
    ['Keep the old logo on the page?', 'Remove the old logo from the page?'],
    ['Confirm the hotel booking.', 'Cancel the hotel booking.'],
    ['Publish the new price list?', 'Do not publish the new price list?'],
    ['Switch the shop search on?', 'Switch the shop search off?'],
    ['Use "Welcome back" as the subject line?', 'Use "Good news" as the subject line?'],
    ['Delete the folder exports/march.csv?', 'Delete the folder exports/april.csv?'],
    ['Open https://shop.example/a and check the page.', 'Open https://shop.example/b and check the page.'],
    ['Approve the release.', 'Which release?'],
    ['Wähle die Farbe für den Prospekt.', 'Wähle das Papier für den Prospekt.'],
    ['Sign in to the registry on the server to resume.', 'Finish signing in to the registry on the laptop.'],
    ['Sign in to the Studio Drive connector.', 'Finish signing in to the Studio account.'],
    ['Finish the page on the new menu.', 'Continue with the new menu on the page?'],
    [DAY, LIST],
  ])('keeps "%s" and "%s" apart', (older, newer) => {
    expect(repeats(item(newer), item(older))).toBe(false);
  });

  it('looks at the lines below a question that says little by itself', () => {
    const one = item('Approve this:', { context: 'the letter to the members' });
    expect(repeats(item('Approve this:', { context: 'the letter to the members' }), one)).toBe(true);
    expect(repeats(item('Approve this:', { context: 'the text for the poster' }), one)).toBe(false);
  });

  it('goes by the words of the agent also on a card that a plan has read', () => {
    const [ask, context] = ['When do the guests from Northwind come?', 'Twelve people from Hill Street want to know.'];
    const isRead = (one: NeedsOperatorItem): NeedsOperatorItem => ({ ...one, ask, context, reading: {
      kind: 'ask', number: null, oneOfSeveral: false, about: context, quote: one.ask, open: false, answers: [], default: null, brings: [], missing: null,
      priority: 'normal' } });
    expect(repeats(item(DAY_AGAIN), isRead(item(DAY)))).toBe(true);
    expect(repeats(item(ask, { context }), isRead(item(DAY)))).toBe(false);

    const [first, next] = [found('m1', 'RUNNING', DAY, LIST), found('m2', 'RUNNING', DAY_AGAIN, LIST_AGAIN, LOGO)];
    const putAway = done({ ...first, items: first.items.map(isRead) });
    expect(asks(planAsk(next, [putAway], talk([agent(first), agent(next)])))).toEqual([LOGO]);
  });
});

describe('the card of a report', () => {
  const first = found('m1', 'RUNNING', DAY, LIST);
  const next = found('m2', 'RUNNING', DAY_AGAIN, LIST_AGAIN);

  it('is a new one for the first report', () => {
    const plan = planAsk(first, [], talk([agent(first)]));
    expect(asks(plan)).toEqual([DAY, LIST]);
    expect(plan.link?.card ?? null).toBeNull();
  });

  it('stays the same, with the words of the next one that goes on with it', () => {
    const card = stored(first);
    const plan = planAsk(next, [card], talk([agent(first), agent(next)]), [card]);
    expect(asks(plan)).toEqual([DAY_AGAIN, LIST_AGAIN]);
    expect(plan.link).toEqual({ card, askedAgain: false });
  });

  it('loses what the next one no longer names', () => {
    const later = found('m2', 'RUNNING', LIST_AGAIN);
    const card = stored(first);
    expect(asks(planAsk(later, [card], talk([agent(first), agent(later)]), [card]))).toEqual([LIST_AGAIN]);
  });

  it('is left alone by one that does not go on with it, which gets its own', () => {
    const later = found('m2', 'RUNNING', LOGO);
    const card = stored(first);
    expect(planAsk(later, [card], talk([agent(first), agent(later)]))).toEqual({ items: later.items, link: { card: null, askedAgain: false }, retired: card });
  });

  it('stays as a newer question left it when its words are asked again', () => {
    const card = done(first, 'asked_again_later');
    const turns = talk([agent(first), agent(found('m1b', 'RUNNING', LOGO)), agent(next)]);
    expect(planAsk(next, [card], turns)).toEqual({ items: next.items, link: { card: null, askedAgain: false }, retired: card });
    // The very message can come back, such as after the person went back to it in T3.
    expect(planAsk(first, [card], turns).link).toEqual({ card, askedAgain: true });
  });

  it('stays snoozed until something new is asked, also when the words changed a lot', () => {
    const card = stored(first, { status: 'snoozed' });
    const reworded = found('m2', 'RUNNING', 'The Northwind workshop: Tuesday, Thursday or another day in March?', LIST_AGAIN);
    expect(planAsk(reworded, [card], talk([agent(first), agent(reworded)]), [card]).link).toEqual({ card, askedAgain: false });
    const more = found('m2', 'RUNNING', DAY_AGAIN, LIST_AGAIN, LOGO);
    expect(planAsk(more, [card], talk([agent(first), agent(more)]), [card]).link).toEqual({ card, askedAgain: true });
  });

  it('counts as asked now once it asks for a sign-in, and not again for a new link', () => {
    const signIn = (code: string) => `Sign in to the registry: https://registry.example/login?code=${code}`;
    const card = stored(first);
    const asked = found('m2', 'RUNNING', DAY_AGAIN, signIn('AB12'));
    expect(planAsk(asked, [card], talk([agent(first), agent(asked)]), [card]).link).toEqual({ card, askedAgain: true });
    const again = found('m3', 'RUNNING', DAY_AGAIN, signIn('CD34'));
    const shown = stored(asked);
    expect(planAsk(again, [shown], talk([agent(first), agent(asked), agent(again)]), [shown]).link).toEqual({ card: shown, askedAgain: false });
  });

  it('keeps its questions while it shows that very message', () => {
    const card = stored(first, { items: [first.items[1]], metadata: { ...first.metadata, reportedAt: AT } });
    expect(asks(planAsk(first, [card], talk([agent(first)])))).toEqual([LIST]);
    // A version before this rule may have left the other question out.
    expect(asks(planAsk(first, [stored(first, { items: [first.items[1]] })], talk([agent(first)])))).toEqual([DAY, LIST]);
  });

  it('leaves out for good what was dealt with, also beside a point that says the same and one word more', () => {
    const message = found('m2', 'RUNNING', 'Approve the production deploy.', 'Approve the production deploy rollback.');
    const [, more] = message.items;
    // Another version may have taken other words from the message.
    for (const its of [more, { ...more, ask: 'The production deploy rollback: approve it.' }]) {
      const card = stored(message, { items: [its], metadata: { ...message.metadata, reportedAt: AT } });
      expect(asks(planAsk(message, [card], talk([agent(message)])))).toEqual([more.ask]);
    }
  });

  it('comes back when its thread had closed it', () => {
    for (const note of ['superseded_in_t3', 'answered_in_t3']) {
      const card = done(first, note);
      expect(planAsk(next, [card], talk([agent(first), other('m1b', []), agent(next)])).link).toEqual({ card, askedAgain: true });
    }
  });

  it('leaves out what another open card of the thread asks', () => {
    const asked = found('m0', 'NEEDS YOU', LIST);
    const plan = planAsk(next, [stored(asked)], talk([agent(asked), agent(next)]));
    expect(asks(plan)).toEqual([DAY_AGAIN]);
  });

  it('keeps what it shows, although an older card asks it by now', () => {
    const older = stored(found('m0', 'NEEDS YOU', LIST));
    const turns = [agent(older), agent(first), agent(next)];
    const card = stored(first);
    expect(asks(planAsk(next, [card, older], talk(turns), [card]))).toEqual([DAY_AGAIN, LIST_AGAIN]);
    expect(asks(planAsk(next, [older], talk(turns)))).toEqual([DAY_AGAIN]);
  });

  it('shows every question when two open cards become one', () => {
    // The person opened the older one again. The next report takes the place of both.
    const older = stored(found('m1', 'RUNNING', DAY), { fingerprint: 'left to the card after it' });
    const card = stored(found('m2', 'RUNNING', LIST));
    const plan = planAsk(next, [older, card], talk([agent(older), agent(card), agent(next)]), [card, older]);
    expect(asks(plan)).toEqual([DAY_AGAIN, LIST_AGAIN]);
    expect(plan).toMatchObject({ link: { card, askedAgain: false }, over: [older] });
  });

  it('keeps what was answered on it while it shows that very message', () => {
    const answeredBefore = [{ item: first.items[0], answeredAt: AT }];
    const card = stored(first, { items: [first.items[1]], metadata: { ...first.metadata, reportedAt: AT, answeredBefore } });
    expect(planAsk(first, [card], talk([agent(first)]))).toMatchObject({ items: [first.items[1]], answeredBefore });
  });

  it('shows no card when nothing is left', () => {
    const plan = planAsk(found('m2', 'RUNNING', LIST_AGAIN), [stored(found('m0', 'NEEDS YOU', LIST))], talk([other('m0'), agent(next)]));
    expect(plan).toEqual({ items: [] });
  });
});

describe('what the person dealt with', () => {
  const first = found('m1', 'RUNNING', DAY, LIST);
  const next = found('m2', 'RUNNING', DAY_AGAIN, LIST_AGAIN);

  it('stays away while the run that names it cannot know the answer', () => {
    const card = done(first, 'operator_confirmed');
    // The run of the report had begun before the answer.
    const unread = talk([agent(first, 'r1'), person('p1', 'r2'), agent(next, 'r1')], { [card.id]: 1 });
    expect(asks(planAsk(next, [card], unread))).toEqual([]);
    // The answer came after the report, or T3 does not show it yet.
    for (const at of [2, Infinity]) {
      expect(asks(planAsk(next, [card], talk([agent(first, 'r1'), agent(next, 'r2'), person('p1', 'r3')], { [card.id]: at })))).toEqual([]);
    }
  });

  it('shows on a new card when the agent had the answer and still asks', () => {
    const card = done(first, 'operator_confirmed');
    for (const runs of [['r2', 'r2'], ['r2', 'r3'], [null, null]] as const) {
      const plan = planAsk(next, [card], talk([agent(first, 'r1'), person('p1', runs[0]), agent(next, runs[1])], { [card.id]: 1 }));
      expect(asks(plan)).toEqual([DAY_AGAIN, LIST_AGAIN]);
      // The answered one stays under Closed.
      expect(plan).toMatchObject({ retired: card, link: { card: null, askedAgain: false } });
    }
  });

  it('takes words typed in T3 for an answer to the card they closed, and that card goes on', () => {
    const card = done(first, 'answered_in_t3');
    const turns = [agent(first, 'r1'), person('p1', 'r2'), agent(next, 'r1')];
    expect(asks(planAsk(next, [card], talk(turns, { [card.id]: 1 })))).toEqual([]);

    const more = found('m3', 'RUNNING', DAY, LIST, LOGO);
    const plan = planAsk(more, [card], talk([...turns, agent(more, 'r1')], { [card.id]: 1 }));
    expect(asks(plan)).toEqual([LOGO]);
    expect(plan.link).toEqual({ card, askedAgain: true });
    // A later report of that run cannot know the words either. The next run does.
    const open = stored(more, { id: card.id, items: plan.items, metadata: { ...more.metadata, answeredBefore: plan.answeredBefore } });
    const again = found('m4', 'RUNNING', DAY_AGAIN, LIST_AGAIN, LOGO);
    const shows = (runId: string) => asks(planAsk(again, [open], talk([...turns, agent(more, 'r1'), agent(again, runId)], { [card.id]: 1 }), [open]));
    expect(shows('r1')).toEqual([LOGO]);
    expect(shows('r2')).toEqual([DAY_AGAIN, LIST_AGAIN, LOGO]);
  });

  it('shows again once the agent had that very answer, also when it lacks a later one to the same card', () => {
    const LATER = '2026-12-01T09:00:00.000Z';
    const card = stored(first, { metadata: { ...first.metadata, ...answers('m1', { 0: [first.items[0], AT], 1: [first.items[1], LATER] }) } });
    const turns = [agent(first, 'r1'), person('p1', 'r2'), person('p2', 'r3'), agent(next, 'r2')];
    expect(asks(planAsk(next, [card], talk(turns, { [card.id]: [[AT, 1], [LATER, 2]] }), [card]))).toEqual([DAY_AGAIN]);
  });

  it('stays away when only one point was answered, over every report of that run', () => {
    const card = stored(first, { metadata: { ...first.metadata, ...answers('m1', { 0: [first.items[0], AT] }) } });
    const turns = [agent(first, 'r1'), person('p1', 'r2'), agent(next, 'r1')];
    const plan = planAsk(next, [card], talk(turns, { [card.id]: 1 }), [card]);
    expect(asks(plan)).toEqual([LIST_AGAIN]);
    expect(plan.link).toEqual({ card, askedAgain: false });
    // The card moves on to the next report and keeps what was answered on it.
    const moved = stored(next, { id: card.id, items: plan.items, metadata: { ...next.metadata, answeredBefore: plan.answeredBefore } });
    const third = found('m3', 'RUNNING', DAY, LIST);
    expect(asks(planAsk(third, [moved], talk([...turns, agent(third, 'r1')], { [card.id]: 1 }), [moved]))).toEqual([LIST]);
    // The next run had the answer and asks all the same.
    expect(asks(planAsk(third, [moved], talk([...turns, agent(third, 'r3')], { [card.id]: 1 }), [moved]))).toEqual([DAY, LIST]);
  });

  it('stays away as well when the answer went out on a second try, which keeps the time of the first', () => {
    const card = stored(first, { metadata: { ...first.metadata, ...answers('m1', { 0: [first.items[0], '2026-12-01T08:00:09.000Z'] }) } });
    const turns = [agent(first, 'r1'), person('p1', 'r2'), agent(next, 'r1')];
    expect(asks(planAsk(next, [card], talk(turns, { [card.id]: 1 }), [card]))).toEqual([LIST_AGAIN]);
  });

  it('closes the card when nothing else is left on it', () => {
    const card = stored(first, { metadata: { ...first.metadata, ...answers('m1', { 0: [first.items[0], AT] }) } });
    const later = found('m2', 'RUNNING', DAY_AGAIN);
    expect(planAsk(later, [card], talk([agent(first, 'r1'), person('p1', 'r2'), agent(later, 'r1')], { [card.id]: 1 }), [card])).toEqual({ items: [], over: [card] });
  });

  it('stays away as long as every message with the line names it', () => {
    const card = done(first);
    const more = found('m3', 'RUNNING', DAY, LIST, LOGO);
    const turns = [agent(first), agent(next), other('m2b'), agent(more)];
    const plan = planAsk(more, [card], talk(turns));
    expect(asks(plan)).toEqual([LOGO]);
    expect(plan).toMatchObject({ retired: card, link: { card: null } });
    for (const without of [found('mx', 'RUNNING', LIST), found('mx', 'NEEDS YOU', LIST)]) {
      expect(asks(planAsk(more, [card], talk([agent(first), agent(without), agent(more)])))).toEqual([DAY, LOGO]);
    }
    expect(asks(planAsk(more, [card], talk([agent(first), other('mx', []), agent(more)])))).toEqual([DAY, LIST, LOGO]);
  });

  it('follows the words from message to message', () => {
    const words = ['Pick the day for the workshop in March.', 'Pick the day for the spring workshop in March.', 'Which day for the spring workshop?'];
    const [one, two, three] = words.map((ask, i) => found(`w${i}`, 'RUNNING', ask));
    expect(repeats(three.items[0], one.items[0])).toBe(false);
    const hidden = stored(one, { status: 'hidden', resolvedAt: AT, resolutionNote: 'too early for me' });
    expect(asks(planAsk(three, [hidden], talk([agent(one), agent(two), agent(three)])))).toEqual([]);
  });

  it.each([
    ['Delete the old exports?', 'I wait.', 'I delete them at 18:00 PKT.', true],
    ['Delete the old exports?', 'I delete them at 18:00 PKT.', 'I delete them at 19:00 PKT.', false],
    [DAY, 'Thursday.', 'Tuesday.', true],
    [DAY, 'Thursday.', 'I go with Thursday.', false],
    [LIST, 'I print the list as it stands today.', 'As it stands, the list goes to print today.', false],
    [LIST, 'I print the list as it stands today.', 'I print the list with the changes of Dana Reyes today.', true],
  ])('of "%s" with the default "%s" and then "%s" shows again: %s', (ask, before, after, shows) => {
    const [one, two] = [found('m1', 'RUNNING', [ask, before]), found('m2', 'RUNNING', [ask, after])];
    expect(planAsk(two, [done(one)], talk([agent(one), agent(two)])).items.length > 0).toBe(shows);
  });

  it.each([
    ['Approve the production deploy.', 'Approve the production deploy rollback.', true],
    ['Approve the production deploy.', 'Approve the rollback of the production deploy.', true],
    ['Merge pull request 12.', 'Merge pull request 12 into the release.', true],
    ['Approve the price list.', 'Approve the price list and the logo.', true],
    ['Approve the price list.', 'The new price list still waits for your approval, so that the printers can start.', false],
    ['Approve the price list.', 'Approve the price list by 14:00 PKT.', false],
    ['Sign in to the Paper connector to resume.', 'Please finish signing in to Paper.', false],
    ['Pick the launch day for the new site.', 'The launch day for the new site: pick one.', false],
    ['Approve the launch plan.', 'Approve the launch plan for phase one.', true],
  ])('"%s" says nothing about more than that. After it "%s" shows: %s', (older, newer, shows) => {
    const [one, two] = [found('m1', 'RUNNING', older), found('m2', 'RUNNING', newer)];
    expect(repeats(two.items[0], one.items[0])).toBe(true);
    expect(planAsk(two, [done(one)], talk([agent(one), agent(two)])).items.length > 0).toBe(shows);
    // The same for a yes that the agent has not heard yet.
    const answered = done(one, 'operator_confirmed');
    expect(planAsk(two, [answered], talk([agent(one, 'r1'), agent(two, 'r1'), person('p1', 'r2')], { [answered.id]: 2 })).items.length > 0).toBe(shows);
  });

  it('is asked anew when a newer card shows it', () => {
    // It was put away, dropped by the agent and asked again. The message that dropped it is out of sight by now.
    const old = { ...done(found('m0', 'RUNNING', DAY)), fingerprint: 'left to the card after it' };
    const card = stored(first);
    expect(asks(planAsk(next, [old, card], talk([agent(first), agent(next)]), [card]))).toEqual([DAY_AGAIN, LIST_AGAIN]);
  });

  it('says nothing about a card that a rule or a merged pull request closed', () => {
    for (const note of ['pr_merged', 'archived_or_deleted']) {
      expect(asks(planAsk(next, [done(found('m0', 'NEEDS YOU', DAY), note)], talk([agent(first), agent(next)])))).toEqual([DAY_AGAIN, LIST_AGAIN]);
    }
  });

  it('keeps the card closed for the message it was closed on', () => {
    expect(planAsk(first, [done(first)], talk([agent(first)])).items).toEqual([]);
  });
});

describe('what was said to a card', () => {
  const first = found('m1', 'RUNNING', DAY);
  const at = (minute: number) => `2026-12-01T08:0${minute}:00.000Z`;
  const turns = [agent(first), person('p1'), agent(first), person('p2')].map((turn, i) => ({ ...turn, at: at(i) }));

  it('is what went out from it, and the words typed in T3 that closed it', () => {
    const typed = done(first, 'answered_in_t3');
    const answeredBefore = [{ item: first.items[0], answeredAt: at(1) }];
    const cards = [{ ...typed, id: 'typed', resolvedAt: at(3) }, { ...stored(first), id: 'moved', metadata: { answeredBefore } }, { ...stored(first), id: 'open' }];
    const { said } = talkOf(turns, cards, [{ cardId: 'moved', sentAt: at(2), at: 2 }]);
    expect(Object.fromEntries(said)).toEqual({ typed: [{ sentAt: at(3), at: 3 }], moved: [{ sentAt: at(1), at: 1 }, { sentAt: at(2), at: 2 }] });
  });

  it('is nothing when the agent closed it by a message of its own', () => {
    expect(talkOf(turns, [{ ...done(first, 'answered_in_t3'), resolvedAt: at(2) }], []).said.size).toBe(0);
  });
});

describe('a question of a finished agent', () => {
  it('takes over the card it asks again, and stays asleep there', () => {
    const report = stored(found('m1', 'RUNNING', LIST), { status: 'snoozed' });
    const wish = found('m2', 'DONE', LIST_AGAIN);
    const plan = planAsk(wish, [report], talk([agent(report), agent(wish)]), [report]);
    expect(plan).toMatchObject({ link: { card: report, askedAgain: false } });
  });

  it('is left out when the person put it away', () => {
    const wish = found('m2', 'DONE', LIST_AGAIN);
    const card = found('m1', 'RUNNING', LIST);
    expect(planAsk(wish, [done(card)], talk([agent(card), agent(wish)])).items).toEqual([]);
  });

  it('goes on with the open card, also when a closed one had the same words', () => {
    const before = done(found('m1', 'DONE', LIST), 'operator_confirmed');
    const open = stored(found('m2', 'DONE', LIST_AGAIN));
    const wish = found('m3', 'DONE', LIST);
    const plan = planAsk(wish, [before, open], talk([agent(before), agent(open), agent(wish)]), [open]);
    expect(plan).toEqual({ items: wish.items, link: { card: open, askedAgain: false }, retired: before });
  });

  it('is asked again only by a message that names all of it', () => {
    const { items } = found('m1', 'RUNNING', DAY, LIST);
    const newer = (...pairs: Pair[]) => found('m2', 'DONE', ...pairs).items;
    expect(asksAllOf(newer(LIST_AGAIN), items)).toBe(false);
    expect(asksAllOf(newer(LOGO, LIST_AGAIN, DAY_AGAIN), items)).toBe(true);
    expect(asksAllOf(newer(LOGO), [])).toBe(false);
  });
});

describe('whether a newer message goes on with a card', () => {
  const card = stored(found('m1', 'DONE', DAY, LIST));

  it('takes one question that both ask', () => {
    for (const inPassing of [true, false]) {
      expect(goesOnWith(found('m2', 'RUNNING', LOGO, LIST_AGAIN), card, inPassing)).toBe(true);
      expect(goesOnWith(found('m2', 'RUNNING', LOGO), card, inPassing)).toBe(false);
    }
  });

  it('takes one thing that both speak of, in quite other words, unless the agent stops for it', () => {
    const reworded = found('m2', 'RUNNING', 'The Northwind workshop: Tuesday, Thursday or another day in March?');
    expect(goesOnWith(reworded, card, true)).toBe(true);
    expect(goesOnWith(reworded, card, false)).toBe(false);
  });
});

describe('an agent that stops for a question of a report', () => {
  const report = stored(found('m1', 'RUNNING', DAY, LIST));
  const stop = found('m2', 'NEEDS YOU', LIST_AGAIN);

  it('asks on the card of the report, as a new question', () => {
    const plan = planAsk(stop, [report], talk([agent(report), agent(stop)]), [report]);
    expect(plan).toEqual({ items: stop.items, link: { card: report, askedAgain: true } });
  });

  it('asks on the card these very words had before, and the report is over', () => {
    const before = done(found('m0', 'NEEDS YOU', LIST_AGAIN), 'operator_confirmed');
    const plan = planAsk(stop, [before, report], talk([agent(before), agent(report), agent(stop)]), [report]);
    expect(plan).toEqual({ items: stop.items, over: [report] });
  });

  it('is none of this without a report', () => {
    expect(planAsk(stop, [], talk([agent(stop)]))).toEqual({ items: stop.items });
  });

  it('waits already when it says the same words once more as it is done, until that card is closed', () => {
    const wish = found('m3', 'DONE', LIST_AGAIN);
    const turns = [agent(report), agent(stop), agent(wish)];
    expect(planAsk(wish, [stored(stop)], talk(turns), [report])).toEqual({ items: [], over: [report] });
    expect(planAsk(wish, [done(stop, 'superseded_in_t3')], talk(turns))).toEqual({ items: wish.items, link: { card: null, askedAgain: false } });
  });
});
