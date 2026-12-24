import { describe, expect, it } from 'vitest';
import type { NeedsOperatorItem } from '../types.js';
import { numberedAnswers } from './numbered.js';

const item = (ask: string, defaultAction = ''): NeedsOperatorItem =>
  ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
const card = (items: NeedsOperatorItem[]) => ({ kind: 'decision' as const, items, summary: items[0].ask, recommendedDefault: null });
const FIVE = card([item('Which colour for the button?'), item('Shall I rename the folder?'), item('Which day for the workshop?'),
  item('Remove the old logo', 'I remove it'), item('How many seats?')]);
/** What a text settles, by the numbers of the items. */
const read = (text: string, asked = FIVE) => {
  const said = numberedAnswers(asked, text);
  return said && { isWhole: said.isWhole, ...Object.fromEntries([...said.settled].map(([index, words]) => [index + 1, words])) };
};

describe('Lines with the numbers of the items', () => {
  it.each([
    ['1. blue\n2. yes\n3. Tuesday\n4. ok\n5. 12'],
    ['1) blue\n2) yes\n3) Tuesday\n\n4) ok\n5) 12\n'],
    ['1: blue\n2: yes\r\n3: Tuesday\n4 - ok\n5.  12'],
    ['[Re: Which colour for the button?]\n\n1. blue\n2. yes\n3. Tuesday\n4. ok\n5. 12'],
    ['5. 12\n4. ok\n3. Tuesday\n2. yes\n1. blue'],
  ])('answers each of them: %j', (text) => {
    expect(read(text)).toEqual({ isWhole: true, 1: 'blue', 2: 'yes', 3: 'Tuesday', 4: 'ok', 5: '12' });
  });

  it('says nothing of a number that has no line', () => {
    expect(read('1. blue\n2. yes\n4. no\n5. 12')).toEqual({ isWhole: true, 1: 'blue', 2: 'yes', 4: 'no', 5: '12' });
    expect(read('3. Move to Tuesday next week.')).toEqual({ isWhole: true, 3: 'Move to Tuesday next week.' });
  });

  it.each(['later', 'Later.', '?', 'which one do you mean?', 'tomorrow', 'not sure yet', 'let me think', "I'll do it tonight", 'I look at it', 'wait', 'hold', 'skip',
    'yes, but ask Dana first', 'yes, once the tests are green', 'maybe the blue one', 'see 2', 'same as 1', "I don't know", 'no idea', '...', '-', 'hmm', 'thanks',
    'explain why', 'status', 'sp\u00e4ter', 'morgen', 'demain', 'it still fails', 'not done', 'keep it open', 'the password is blue', 'default', 'Which day for the workshop',
  ])('leaves a line that is no plain answer to a plan: 3. %s', (words) => {
    expect(read(`1. blue\n3. ${words}`)).toEqual({ isWhole: false, 1: 'blue' });
  });

  it.each(['yes', 'accept on all', '1. blue\n2. yes\nthanks', 'Here you are:\n1. blue\n2. yes', '1. blue\n1. red', '1. blue\n6. yes', '1. blue 2. yes', '1 & 2: yes', '1.5 GB',
    '2 weeks', '> 1. blue\n2. yes', '1. blue\n2.', '', '1. Deploy 2. no\n3. Tuesday',
  ])('says nothing about a message that is more or less than such lines: %j', (text) => {
    expect(read(text)?.isWhole ?? false).toBe(false);
  });

  it('takes the day at the end of a line for no number', () => {
    expect(read('3. Move to Dec 31.')).toEqual({ isWhole: true, 3: 'Move to Dec 31.' });
    expect(read('3. Move to 31 Dec.')).toEqual({ isWhole: true, 3: 'Move to 31 Dec.' });
    expect(read('3. at 10:30')).toEqual({ isWhole: true, 3: 'at 10:30' });
  });

  it('takes a bare yes for no more than a plan where the person has to do something themselves', () => {
    const asked = card([item('Sign in to the shop once'), item('Call the bank about the new card'), item('Could you upload the contract?'), item('Remove the old logo', 'I wait for you.')]);
    expect(read('1. ok\n2. yes\n3. sure\n4. ok', asked)).toEqual({ isWhole: false });
    expect(read('1. yes\n2. no', card([item('Shall I send the draft to Dana Reyes?'), item('May I sign in with the shared account?')]))).toEqual({ isWhole: true, 1: 'yes', 2: 'no' });
    expect(read('1. done\n2. done\n3. done', asked)).toEqual({ isWhole: true, 1: 'done', 2: 'done', 3: 'done' });
    expect(read('1. Move to Tuesday next week.\n2. Move to Tuesday next week.\n3. Move to 31 Dec.', asked))
      .toEqual({ isWhole: true, 1: 'Move to Tuesday next week.', 2: 'Move to Tuesday next week.', 3: 'Move to 31 Dec.' });
  });

  it('has a typed line win over what Defer writes for the same number', () => {
    const defers = '1. Defer for now. Do not act on this yet.';
    expect(read(`${defers}\n\n1. blue\n2. yes`)).toEqual({ isWhole: true, 1: 'blue', 2: 'yes' });
    expect(read(`${defers}\n\n2. yes`)).toEqual({ isWhole: false, 2: 'yes' });
    expect(read(`1. blue\n${defers}`)).toBeNull();
  });

  it('goes by the numbers that the card shows', () => {
    const asked = card([{ ...item('Which colour?'), itemNumber: 2 }, { ...item('How many seats?'), itemNumber: 4 }]);
    expect(read('2. blue\n4. 12', asked)).toEqual({ isWhole: true, 1: 'blue', 2: '12' });
    expect(read('1. blue', asked)).toBeNull();
  });
});
