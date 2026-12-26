import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, Talks, waitsOn } from '../../__tests__/made-up-talk.js';
import { NOW, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';

let talks: Talks;
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => {
  talks.stop();
  vi.useRealTimers();
});

const THEO = 'Theo Nakamura';
const birthday = pull('acme/shop', 230, 'feat(cards): birthdays');
/** The task of the birthday card has a pull request, as its tracker says, and Theo has to look at it. */
const withPull = (pulls = [birthday]) => {
  const { board: [cards, ...others], ...life } = clients();
  const issues = cards.issues.map((one) => (one.issueKey === 'ENG-14' ? { ...one, pullRequests: pulls } : one));
  return { ...life, board: [{ ...cards, issues }, ...others] };
};

describe('what stands over the messages', () => {
  it('is the task with its pull request, and a message that names both is there once', async () => {
    talks = await Talks.start(withPull());
    talks.chat(THEO, [[THEO, 'ENG-14 looks nice'], [THEO, '#230 in acme/shop is ready'], ['You', 'So ENG-14 is ready in #230 of acme/shop?'], [THEO, 'ENG-15 comes after ENG-14']]);
    expect(await talks.said('Gift cards')).toEqual([
      'task:ENG-14 | Theo Nakamura: ENG-15 comes after ENG-14 | certain: Names ENG-14',
      'task:ENG-15 | Theo Nakamura: ENG-15 comes after ENG-14 | certain: Names ENG-15',
      '230 | to Theo Nakamura: So ENG-14 is ready in #230 of acme/shop? | certain: Names #230 in acme/shop',
      '230 | Theo Nakamura: #230 in acme/shop is ready | certain: Names #230 in acme/shop',
      'task:ENG-14 | Theo Nakamura: ENG-14 looks nice | certain: Names ENG-14',
    ]);
    expect(await talks.heads('Gift cards')).toEqual(['A card for birthdays | ENG-14 | task:ENG-14 230', 'Size table | ENG-15 | task:ENG-15']);
  });

  it('keeps a message and reminder on both named pulls under the same task', async () => {
    const pulls = [230, 231].map((number) => waitsOn('theo-n', 'acme/shop', number, `Cards ${number}`));
    talks = await Talks.start(withPull(pulls));
    talks.chat(THEO, [[THEO, 'Check acme/shop#230 and acme/shop#231'], [THEO, 'Only acme/shop#230 is ready']]);
    await talks.messages.caughtUp();
    const { messages, matters } = talks.messages.answer(talks.workstream('Gift cards'));
    const both = pulls.map(({ url }) => `pull:${url}`);
    expect.soft(messages.filter(({ text }) => text.startsWith('Check')).map(({ about }) => about).sort()).toEqual(both);
    expect(messages.filter(({ text }) => text.startsWith('Only')).map(({ about }) => about)).toEqual([both[0]]);
    expect(matters).toHaveLength(1);
    expect(matters[0].waits.map(({ about }) => about).sort()).toEqual(both);
  });

  it('stays the task when the pull request has landed', async () => {
    talks = await Talks.start(withPull());
    talks.chat(THEO, [[THEO, '#230 in acme/shop is ready']]);
    await talks.messages.caughtUp();
    await talks.look(withPull([]));
    expect(await talks.heads('Gift cards')).toEqual(['A card for birthdays | ENG-14 | 230']);
  });

  it('has what waits on somebody too, each person once, also when nobody spoke of it', async () => {
    const { board, ...life } = withPull([{ ...birthday, ...waitsOn('theo-n', 'acme/shop', 230, birthday.title) }]);
    const [cards] = board;
    cards.issues = cards.issues.map((one) => (one.issueKey === 'ENG-15' ? { ...one, assigneeName: 'Lee Park', stateName: 'Blocked' } : one));
    talks = await Talks.start({ ...life, board });
    expect(await talks.heads('Returns')).toEqual(['Return policy page | #214 | 214 | Theo: review']);
    talks.chat(THEO, [[THEO, 'ENG-15 is next']]);
    expect(await talks.heads('Gift cards')).toEqual(['Size table | ENG-15 | task:ENG-15 | Lee: answer', 'A card for birthdays | ENG-14 | 230 | Theo: review']);
    const { matters: [, second] } = talks.messages.answer(talks.workstream('Gift cards'));
    // The reminder is about the pull request that waits, and not about its task.
    expect(second.waits).toEqual([{ on: 'Theo', kind: 'review', text: birthday.title, ref: '#230', since: null, url: birthday.url, about: `pull:${birthday.url}` }]);
  });

  it('is the workstream for what is about all of it', async () => {
    talks = await Talks.start();
    talks.chat(THEO, [[THEO, 'ENG-15 is good']]);
    await talks.messages.caughtUp();
    talks.messages.change(talks.shown('Gift cards')[0].id, { about: 'workstream' });
    expect(await talks.heads('Gift cards')).toEqual(['Gift cards |  | workstream']);
  });

  it('is a thread as long as that has neither, and links to no address but one of the web', async () => {
    const { machines: [one], board } = clients();
    const cards = row('linear:linearProjects', 'Gift cards', 'Acme', [['ENG-15', 'Size table']]);
    cards.issues[0].url = 'javascript:alert(1)';
    talks = await Talks.start({ machines: [{ ...one, threads: [...one.threads.filter(({ id }) => id !== 'cards'), thread('shop', 'Acme: Gift cards', { id: 'cards' })] }], board: [cards, ...board.slice(1, 3), reviews([])] });
    talks.store.updateCommsState(talks.draft('Lee Park', 'Hi Lee, may I have the texts for the gift cards? Dana', 'cards').id, 'approved');
    talks.chat(THEO, [[THEO, 'ENG-15 is good', 300]]);
    expect(await talks.heads('Gift cards')).toEqual(['Size table | ENG-15 | task:ENG-15', 'Acme: Gift cards |  | thread:Studio:cards']);
    expect(talks.messages.answer(talks.workstream('Gift cards')).matters.map(({ url }) => url)).toEqual([null, null]);
  });
});
