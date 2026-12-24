import { describe, expect, it } from 'vitest';
import { readClosingAsk } from '../collectors/closing-card.js';
import { parseClosingBlock } from '../collectors/t3.js';

const AT = '2026-12-01T08:00:00.000Z';
const read = (...lines: string[]) => parseClosingBlock(['The site is up.', '', ...lines].join('\n'), AT)!;
/** Each point as `number. question -> default`. */
const points = (...lines: string[]) =>
  read(...lines).items.map((i) => `${i.itemNumber}. ${i.ask} -> ${i.hasDefault ? i.defaultAction : '-'}`);
const card = (...lines: string[]) => {
  const text = ['The site is up.', '', ...lines].join('\n');
  return readClosingAsk('thread-1', 'Studio site', text, parseClosingBlock(text, AT)!);
};

describe('the list below the line', () => {
  it('reads two numbered lists, each number with its own default', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '1. Pick the name of the shop.', '2. Pick the launch day.',
      'Default:', '1. Keep the old name.', '2. Use Monday.')).toEqual([
      '1. Pick the name of the shop. -> Keep the old name.', '2. Pick the launch day. -> Use Monday.']);
  });

  it('matches defaults by number, also when some points have none', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', '3. Pick the picture.',
      'Default:', '3. Use the harbour.', '1. Keep the old name.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> -', '3. Pick the picture. -> Use the harbour.']);
  });

  it('gives a single default to every point', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '- Pick the name.', '- Pick the day.', 'Default: Keep what stands there now.')).toEqual([
      '1. Pick the name. -> Keep what stands there now.', '2. Pick the day. -> Keep what stands there now.']);
  });

  it('gives a single default with a number only to that point', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default:', '2. Use Monday.')).toEqual([
      '1. Pick the name. -> -', '2. Pick the day. -> Use Monday.']);
  });

  it('reads bullets and plain lines like numbers', () => {
    for (const mark of ['- ', '* ', '• ', '- [ ] ', '']) {
      expect(points('NEEDS YOU', 'Needs operator:', `${mark}Pick the name.`, `${mark}Pick the day.`,
        'Default:', `${mark}Keep the old name.`, `${mark}Use Monday.`), mark).toEqual([
        '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
    }
  });

  it('allows blank lines between the points and before the lists', () => {
    expect(points('**NEEDS YOU**', '', '**Needs operator:**', '', '1. Pick the name.', '', '2. Pick the day.', '',
      '**Default:**', '', '1. Keep the old name.', '', '2. Use Monday.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
  });

  it('keeps wrapped and indented lines with their point', () => {
    const { items } = read('NEEDS YOU', 'Needs operator:', '1. Pick the picture for the top', '   of the page.', '   - the harbour', '   - the workshop',
      '2. Pick the day.');
    expect(items.map((i) => i.ask)).toEqual(['Pick the picture for the top of the page.', 'Pick the day.']);
    expect(items[0].context).toBe('the harbour\nthe workshop');
  });

  it('reads one question that runs over two plain lines as one', () => {
    expect(points('NEEDS YOU', 'Needs operator:', 'Please open the export and say', 'whether the columns are right.')).toEqual([
      '1. Please open the export and say whether the columns are right. -> -']);
  });

  it('keeps the words before a list that say what it is about', () => {
    const { items } = read('NEEDS YOU', 'Needs operator: For the March letter, please say yes to:', '- the new title', '- the shorter footer');
    expect(items.map((i) => [i.ask, i.context])).toEqual([
      ['the new title', 'For the March letter, please say yes to:'], ['the shorter footer', 'For the March letter, please say yes to:']]);
    expect(read('NEEDS YOU', 'Needs operator: Two things:', '1. Pick the name.', '2. Pick the day.').items[0].context ?? null).toBeNull();
  });

  it('leaves out a point that asks nothing', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. None for the import.')).toEqual(['1. Pick the name. -> -']);
    expect(read('RUNNING', 'Needs operator:', '- none', 'Default: none').items).toEqual([]);
  });

  it('takes ordinary text below the list for no question of its own', () => {
    const PAGE = 'Pull request: https://example.com/shop/12?tab=files';
    for (const state of ['RUNNING', 'DONE']) {
      // An empty line says as little as before, also with a link or a remark further down.
      expect(read(state, 'Needs operator:', '', PAGE)).toEqual({ state, items: [], hadExplicitAskLine: false });
      expect(points(state, 'Needs operator:', '', 'Pick the name.')).toEqual(['1. Pick the name. -> -']);
      expect(points(state, 'Needs operator:', '', 'The invoice still has to come from you.')).toHaveLength(1);
      expect(points(state, 'Needs operator:', '', '- the new title')).toHaveLength(1);
    }
    // An agent that stopped needs somebody, whatever it writes.
    expect(points('NEEDS YOU', 'Needs operator:', '', PAGE)).toHaveLength(1);

    const { items } = read('RUNNING', 'Needs operator:', 'Pick the name.', '', 'The import goes well.', 'Page 3 is in.', '', 'Which day fits?');
    expect(items.map((i) => [i.ask, i.context ?? null])).toEqual([['Pick the name.', 'The import goes well.\nPage 3 is in.'], ['Which day fits?', null]]);
    // What stands above a default is still a question.
    expect(points('RUNNING', 'Needs operator:', 'The name, old or new.', '', 'The day, Monday or Tuesday.', '', 'Default:', 'Old.', 'Monday.')).toEqual([
      '1. The name, old or new. -> Old.', '2. The day, Monday or Tuesday. -> Monday.']);
  });

  it('reads the number of a day as a part of it', () => {
    for (const day of ['24. December', '1. March at 18:00', '3. May.']) {
      expect(points('RUNNING', 'Needs operator:', 'Pick the day.', `Default: ${day}`), day).toEqual([`1. Pick the day. -> ${day}`]);
      expect(points('RUNNING', 'Needs operator:', 'Pick the day.', 'Default:', day), day).toEqual([`1. Pick the day. -> ${day}`]);
    }
    expect(points('RUNNING', 'Needs operator:', '24. December or 31. December for the party?', 'Default: 31. December')).toEqual([
      '1. 24. December or 31. December for the party? -> 31. December']);
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default: 24. December').map((point) => point.split(' -> ')[1]))
      .toEqual(['24. December', '24. December']);
    // With a list, or before a question, the number is that of the point.
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the month.', 'Default:', '1. Keep the old one.', '2. March.')).toEqual([
      '1. Pick the name. -> Keep the old one.', '2. Pick the month. -> March.']);
    expect(points('RUNNING', 'Needs operator:', '3. May I send the letter?', 'Default: 3. Yes.')).toEqual(['3. May I send the letter? -> Yes.']);
    expect(points('RUNNING', 'Needs operator:', 'Take (1) the old or (2) the new name.', 'Default: 2.')).toEqual(['1. Take (1) the old or (2) the new name. -> 2.']);
  });

  it('keeps the time of each default', () => {
    const { items } = read('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.',
      'Default:', '1. Keep the old name at 18:00.', '2. Use Monday.');
    expect(items.map((i) => Boolean(i.deadlineAt))).toEqual([true, false]);
  });

  it('takes a default from below its point, and one with a number in its label', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '   Default: Keep the old name.', '2. Pick the day.', '   Default: Use Monday.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default 2: Use Monday.', 'Default 1: Keep the old name.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
  });

  it('takes a question with a list of answers for one question', () => {
    for (const question of ['Which picture fits the page?', 'Pick one of these pictures:']) {
      const { items } = read('NEEDS YOU', `Needs operator: ${question}`, '1. the harbour', '2. the workshop', 'Default: the harbour');
      expect(items.map((i) => [i.ask, i.context, i.defaultAction]), question).toEqual([[question, '1. the harbour\n2. the workshop', 'the harbour']]);
    }
    // Each line asks for itself here.
    expect(read('NEEDS YOU', 'Needs operator: Two questions?', '- Which picture fits?', '- Which day is best?').items).toHaveLength(2);
  });

  it('gives the time that stands above a list to each point without one', () => {
    const { items } = read('RUNNING', 'Needs operator: Two answers by 18:00 today:', '1. Pick the name.', '2. Pick the day by 16:00 today.');
    expect(items.map((i) => i.deadlinePkt)).toEqual(['today 18:00', 'today 16:00']);
  });

  it('keeps every word that belongs to a question', () => {
    expect(points('RUNNING', 'Needs operator: Pick the name.', 'Default:', '- Keep the old name.')).toEqual(['1. Pick the name. -> Keep the old name.']);
    expect(read('RUNNING', 'Needs operator: For the shop: (1) pick the name; (2) pick the day').items.map((i) => i.context)).toEqual(['For the shop:', 'For the shop:']);
    const { items } = read('RUNNING', 'Needs operator:', 'Pick the name.', 'Pick the day.', 'I go on with the import.');
    expect(items.map((i) => [i.ask, i.context ?? null])).toEqual([['Pick the name.', null], ['Pick the day.', 'I go on with the import.']]);
  });

  it('reads what stands on the line as before', () => {
    expect(points('NEEDS YOU', 'Needs operator: Pick the name', 'of the shop.', 'Default: Keep the old', 'name.')).toEqual([
      '1. Pick the name of the shop. -> Keep the old name.']);
    // Nothing on the line and nothing below it: the message still waits for the person.
    expect(read('NEEDS YOU', 'Needs operator:')).toMatchObject({ items: [], hadExplicitAskLine: false });
  });

  it('finds the state word above a very long list', () => {
    const long = Array.from({ length: 12 }, (_, i) => `${i + 1}. Pick the wording of page ${i + 1}. ${'It says what the shop sells and to whom. '.repeat(9)}`);
    expect(read('RUNNING', 'Needs operator:', ...long).items).toHaveLength(12);
  });
});

describe('asks under RUNNING and DONE', () => {
  it('reads several questions in one line', () => {
    expect(points('RUNNING', 'Needs operator: (1) Pick the name; (2) pick the day', 'Default: (1) Keep the old name; (2) use Monday')).toEqual([
      '1. Pick the name -> Keep the old name', '2. pick the day -> use Monday']);
  });

  it('reads the numbered questions above only when the line speaks of them', () => {
    const body = ['1. Pick the name.', '   Default: keep the old one', '2. Pick the day.', '   Default: use Monday', ''];
    expect(points(...body, 'RUNNING', 'Needs operator: decisions 1 and 2 above')).toHaveLength(2);
    expect(points(...body, 'RUNNING', 'Needs operator: Say which printer to use.')).toEqual(['1. Say which printer to use. -> -']);
  });

  it('takes "none until" and its like for nothing, but not under NEEDS YOU', () => {
    for (const words of ['none', 'none right now', 'nothing', 'None until the import has ended.', 'none unless the test fails',
      'nothing for now, once the import ends the numbers follow', 'None, unless you want another colour.', '(none)', '[none]', '- none', '— none',
      '(No)', 'nothing to approve', 'Nothing to sign off yet.', 'nothing for you to decide', 'nothing further', 'nothing outstanding', 'none remaining',
      'none left', 'not at the moment', 'not right now', 'nothing required of you', 'Nothing needs your attention.', 'nothing waits on you', 'no longer needed',
      'no open items', 'All good.', 'None. Please ignore the earlier alert.']) {
      expect(read('RUNNING', `Needs operator: ${words}`).items, words).toEqual([]);
      expect(read('DONE', `Needs operator: ${words}`).items, words).toEqual([]);
    }
    // What follows after a blank line is no longer the answer to who is needed.
    expect(read('RUNNING', 'Needs operator: none', '', 'Please note that the import takes an hour.').items).toEqual([]);
    for (const words of ['none until you say yes to the price', 'None of the pictures fit, pick another.', 'None, but please pick the name.',
      'none if the name is fine, is it?', 'Nothing to add: pick the name.', 'All set, please pick the time.', 'None. Please ignore the old list, and pick a new name.',
      'Nothing needs your attention but the name.']) {
      expect(read('RUNNING', `Needs operator: ${words}`).items, words).toHaveLength(1);
    }
    expect(read('NEEDS YOU', 'Needs operator: none until the test fails').items).toHaveLength(1);
  });

  it('gives them a calm priority, except a sign-in while the agent goes on', () => {
    expect(card('RUNNING', 'Needs operator: Review and merge the pull request, it is blocked.')).toMatchObject({ kind: 'pr_review', priority: 'normal' });
    expect(card('RUNNING', 'Needs operator: Pick the name.')).toMatchObject({ kind: 'decision', priority: 'normal' });
    expect(card('RUNNING', 'Needs operator: Sign in to the shop account.')).toMatchObject({ kind: 'auth_grant', priority: 'urgent' });
    expect(card('DONE', 'Needs operator: One listen to the recording, whenever convenient.')).toMatchObject({ kind: 'decision', priority: 'low' });
    expect(card('DONE', 'Needs operator: Sign in to the shop account.')).toMatchObject({ kind: 'auth_grant', priority: 'low' });
    expect(card('NEEDS YOU', 'Needs operator: Review and merge the pull request, it is blocked.')).toMatchObject({ kind: 'pr_review', priority: 'urgent' });
  });

  it('names what is asked in passing by its thread alone, and everything else by its words', () => {
    const asked = (state: string, words: string, ...above: string[]) => card(...above, state, `Needs operator: ${words}`).fingerprint;
    expect(asked('RUNNING', 'Pick the name.')).toBe(asked('DONE', 'Pick the launch day.'));
    expect(asked('NEEDS YOU', 'Pick the name.')).not.toBe(asked('NEEDS YOU', 'Pick the launch day.'));
    // A draft waits for its own answer.
    const draft = ['**Draft for Dana Reyes, email**', '', 'Hello Dana, the pictures are ready.', ''];
    expect(asked('RUNNING', 'Send the draft.', ...draft)).not.toBe(asked('RUNNING', 'Pick the name.'));
  });
});
