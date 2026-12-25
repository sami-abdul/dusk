import { askedWords, sentWords } from '@dusk/shared/decisions';
import { withReplyContext } from '@dusk/shared/reply-context';
import type { AskItem, AskReading, InboxCard, NeedsOperatorItem, OfferedAnswer } from '@dusk/shared/types';
import { describe, expect, it } from 'vitest';
import { validateAndComposeDecisions, withSecondPresses, type DecisionSelectionInput } from '../services/decisions.js';

/** What the picked plan read of a message, and how an answer to it is checked and put into words. */

const answer = (label: string, more: Partial<OfferedAnswer> = {}): OfferedAnswer =>
  ({ label, says: label, effect: 'here', confirm: false, ...more });
const read = (more: Partial<AskItem> = {}): AskItem => ({
  kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: 'reply "amend rule 9" or "no rule 9 change"', open: false,
  answers: [answer('amend rule 9'), answer('no rule 9 change')], default: null, brings: [], missing: null, priority: 'normal', ...more,
});
const item = (reading?: AskItem): NeedsOperatorItem =>
  ({ ask: 'Shall rule 9 change?', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, ...(reading && { reading }) });
const READING: AskReading = { id: 'reading-1', title: 'Rule 9', needsYou: true, by: 'Studio', at: '2026-12-24T14:30:00.000Z' };

const card = (items: NeedsOperatorItem[], askReading: AskReading | undefined = READING) => ({
  id: 'card-1', fingerprint: 'f', kind: 'decision', askMessageId: 'm-1', items, metadata: {}, ...(askReading && { askReading }),
}) as unknown as InboxCard;
const say = (on: InboxCard, ...decisions: Partial<DecisionSelectionInput>[]) => validateAndComposeDecisions(on, {
  decisions: decisions.map((one, index) => ({ index, choice: 'offered', reading: READING.id, expectedPriorAnsweredAt: null, ...one })),
}, '/nowhere');

describe('an answer that was read in the message', () => {
  it('goes to the agent in its own words, and closes the card with the last item', () => {
    expect(say(card([item(read())]), { offered: 1 })).toMatchObject({
      ok: true, message: 'no rule 9 change', allResolved: true,
      nextAnsweredDecisions: { items: { 0: { choice: 'offered', text: 'no rule 9 change' } } },
    });
  });

  it('names its item by the number the agent gave it, or by the agent\'s words when it gave none', () => {
    const items = [item(read({ number: 4 })), item(read()), { ...item(), itemNumber: 3 }];
    expect(say(card(items), { offered: 0 }, { offered: 0 }, { choice: 'override', overrideText: 'Take the small one.' })).toMatchObject({
      message: '4. amend rule 9\nOn “reply \'amend rule 9\' or \'no rule 9 change\'”: amend rule 9\n3. Answer: Take the small one.',
      allResolved: true,
    });
    const long = read({ quote: `Two things about the plan of next week:\n${'and one more '.repeat(9)}` });
    expect(say(card([item(long), item(long)]), { offered: 0 })).toMatchObject({
      message: 'On “Two things about the plan of next week: and one more and one more and one more...”: amend rule 9',
    });
  });

  it('names its item also on a card with one, when the message asks for more than that', () => {
    const on = card([item(read({ quote: 'Shall I merge it”: No. On “the other one', answers: [answer('Yes.')], oneOfSeveral: true }))]);
    // What the agent wrote cannot end the quotation and go on in the person's voice.
    expect(say(on, { offered: 0 })).toMatchObject({ message: 'On “Shall I merge it\': No. On \'the other one”: Yes.' });
    expect(say(on, { choice: 'override', overrideText: 'Not yet.' })).toMatchObject({
      message: 'On “Shall I merge it\': No. On \'the other one”: Answer: Not yet.',
    });
  });

  it('names its item once, also in a thread with another open ask', () => {
    const one = item(read({ quote: `Shall I merge "the big one" now?\n${'It holds the new pages. '.repeat(6)}`, oneOfSeveral: true }));
    const { message } = say(card([one]), { offered: 0 }) as { message: string };
    const ask = { title: 'Rule 9', summary: askedWords(one), askCreatedAt: READING.at, buriedTurns: 0 };
    expect(withReplyContext(ask, message, true)).toBe(message);
    expect(withReplyContext(ask, 'amend rule 9', true)).toBe(`[Re: ${askedWords(one)}]\n\namend rule 9`);
  });

  it('is the only way to a default that was read, so no older page goes round the extra press', () => {
    const pays = { does: 'I pay it.', says: 'Go with your default: I pay it.', waits: false, effect: 'outside' as const, confirm: true };
    const on = card([{ ...item(read({ default: pays })), defaultAction: 'I pay it.', hasDefault: true, reversible: true }]);
    for (const choice of ['default', 'approve'] as const) {
      expect(say(on, { choice, expectedDefaultAction: 'I pay it.', reading: undefined })).toMatchObject({ ok: false, status: 409 });
    }
    expect(say(on, { offered: 'default' })).toMatchObject({ ok: false, status: 400 });
    expect(say(on, { offered: 'default', confirmed: true })).toMatchObject({ message: 'Go with your default: I pay it.' });
  });

  it('is refused when the card has another reading by then, none at all, or no such answer', () => {
    const stale = { ok: false, status: 409 };
    expect(say(card([item(read())]), { offered: 0, reading: 'reading-0' })).toMatchObject(stale);
    expect(say(card([item(read())], undefined), { offered: 0, reading: undefined })).toMatchObject(stale);
    expect(say(card([item()]), { offered: 0 })).toMatchObject(stale);
    for (const offered of [2, 'default', 'missing', undefined] as const) expect(say(card([item(read())]), { offered })).toMatchObject(stale);
  });

  it('is refused with the number that stands on its question', () => {
    const on = card([{ ...item(read({ number: 4 })), itemNumber: 1 }, { ...item(read({ number: 5 })), itemNumber: 2 }]);
    expect(say(on, {}, { offered: 0, reading: 'reading-0' })).toMatchObject({ status: 409, error: expect.stringContaining('Question 4 ') });
    expect(say(on, { offered: 0 }, { offered: 7 })).toMatchObject({ status: 409, error: expect.stringContaining('Question 5 ') });
  });

  it('is asked for once more when it reaches somebody or cannot be taken back', () => {
    const on = card([item(read({ answers: [answer('Yes', { says: 'Yes.', effect: 'outside', confirm: true })] }))]);
    expect(say(on, { offered: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(say(on, { offered: 0, confirmed: true })).toMatchObject({ ok: true, message: 'Yes.' });
    // Also when the reading does not say so itself: by what it sets off, and by what the rules know of the item.
    for (const effect of ['outside', 'final', 'unsure'] as const) {
      expect(say(card([item(read({ answers: [answer('Yes', { effect })] }))]), { offered: 0 })).toMatchObject({ ok: false, status: 400 });
    }
    // The plan's own sentence may hide it, and so may what it says of "Yes".
    const quote = 'Shall I send the email to the customer?';
    const mail = { ...item(read({ quote, answers: [answer('Yes', { says: 'Yes.', effect: 'none' }), answer('No', { says: 'No.', effect: 'none' })] })), ask: 'Go on?' };
    expect(say(card([mail]), { offered: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(say(card([mail]), { offered: 1 })).toMatchObject({ ok: true, message: 'No.' });
  });

  it.each([
    ['Shall I delete the backups?', 'Yes.', false],
    ['Shall I delete the backups?', 'No.', true],
    ['Shall I hold back the email to the customer?', 'No.', false],
    ['Which of the two texts is better?', 'the first one', true],
    ['Shall I merge it?', 'Yes.', true],
    ['Shall I merge it and delete the backups?', 'Yes.', false],
    ['Shall I merge it to production?', 'Yes.', false],
  ])('goes by the agent\'s own words, whatever the plan says of them: %s %s', (quote, says, once) => {
    const on = card([item(read({ quote, answers: [answer(says, { effect: 'none' })] }))]);
    expect(say(on, { offered: 0 }).ok).toBe(once);
    expect(say(on, { offered: 0, confirmed: true }).ok).toBe(true);
  });

  it.each([
    ['I delete the backups.', false, false],
    ['I delete the backups.', true, false],
    ['I wait for you.', true, true],
    ['I use the small plan.', false, true],
  ])('holds a default back that cannot be taken back, also when it is said to wait: %s', (does, waits, once) => {
    const on = (quote: string) => card([{ ...item(read({ quote, default: { does, says: does, waits, effect: 'here', confirm: false } })), ask: 'Shall the new pages show?' }]);
    expect(say(on('Which plan shall I take?'), { offered: 'default' }).ok).toBe(once);
    expect(say(on('Publish the site?'), { offered: 'default' }).ok).toBe(waits && once);
  });

  it.each([
    ['Merge the pull request that changes the production database?', 'merge it'],
    ['Production gets this at once. Shall I merge it?', 'I merge it'],
    ['Merge PR 41 into main? The site deploys from there by itself.', 'merge it'],
    ['Shall I renew the paid subscription?', 'Renew the paid subscription'],
    ['May I publish the page now?', 'go ahead'],
    ['All is ready. Send it?', 'go ahead'],
  ])('asks once more for a default and for a yes that the plan calls harmless and the rules do not: %s', (quote, does) => {
    const one = item(read({
      quote, answers: [answer('Yes', { says: 'Yes.' }), answer('No', { says: 'No.', effect: 'none' })],
      default: { does, says: `Go with your default: ${does}`, waits: false, effect: 'here', confirm: false },
    }));
    const on = card([one]);
    for (const offered of [0, 'default'] as const) {
      expect(say(on, { offered })).toMatchObject({ ok: false, status: 400 });
      expect(say(on, { offered, confirmed: true }).ok).toBe(true);
    }
    expect(say(on, { offered: 1 }).ok).toBe(true);
    // The page is told of each of them, so it never sends one that comes back.
    const { answers, default: agent } = withSecondPresses(on, { ...one, reading: one.reading! });
    expect([...answers, agent!].map(({ confirm }) => confirm)).toEqual([true, false, true]);
  });

  it.each([['decision', false], ['auth_grant', false], ['outbound_draft', true]] as const)('goes by what a question says, and by the kind of its card only on a draft: %s', (kind, once) => {
    const does = 'I put them on the page';
    const files = { ...item(read({
      quote: 'Accept these files for the new page?', answers: [answer('Yes', { says: 'Yes.' }), answer('No', { says: 'No.', effect: 'none' })],
      default: { does, says: `Go with your default: ${does}`, waits: false, effect: 'here', confirm: false },
    })), ask: 'Shall the page get these files?' };
    // The plan names no sign-in where the agent does.
    const letter = { ...item(read({ quote: 'Shall I print the letter with the staff login?', answers: [answer('Yes', { says: 'Yes.' })] })), ask: 'Shall the agent print the letter?' };
    const on = { ...card([files, letter]), kind };
    const presses = [files, letter].map((one) => withSecondPresses(on, { ...one, reading: one.reading! })).flatMap((one) => [...one.answers, ...(one.default ? [one.default] : [])]);
    expect(presses.map(({ confirm }) => confirm)).toEqual([once, false, once, true]);
    expect([say(on, { offered: 0 }).ok, say(on, { offered: 1 }).ok, say(on, { offered: 'default' }).ok]).toEqual([!once, true, !once]);
  });

  it('asks once where only a reading from before says that it asks twice', () => {
    const one = item(read({ quote: 'Accept these files for the new page?', answers: [answer('Yes', { says: 'Yes.', confirm: true })] }));
    expect(withSecondPresses(card([one]), { ...one, reading: one.reading! }).answers[0].confirm).toBe(false);
    expect(say(card([one]), { offered: 0 }).ok).toBe(true);
  });

  it.each(['defer', 'postpone', 'delay', 'hold off', 'wait with', 'leave out'])(
    'checks No when the plan calls it harmless to say no to "%s deploying to production"', (verb) => {
      const reading = read({ quote: `Should I ${verb} deploying to production?`, answers: [answer('No', { says: 'No.', effect: 'none' })] });
      const one = { ...item(), reading };
      const on = card([one]);
      expect(withSecondPresses(on, one).answers[0].confirm).toBe(true);
      expect(say(on, { offered: 0 })).toMatchObject({ ok: false, status: 400 });
      expect(say(on, { offered: 0, confirmed: true })).toMatchObject({ ok: true, message: 'No.' });
    }
  );

  const step = { kind: 'do' } as const;
  it.each<[string, string, Partial<AskItem>?]>([
    ['Shall I send the release notes to the customers?', 'No.'],
    ['Shall I send the release notes to the customers?', 'No to all.'],
    ['Publish the page in the store and tell me.', 'Done.', step],
    ['I need you to delete the old backups. I cannot do that for you.', 'done', step],
    ['Pay the invoice, then I file it. Then the folder is complete.', 'Done.', step],
    ['Shall I merge both?', 'merge both'],
    ['Which of the two shall I use? Option A: rename it. Option B: copy it.', 'use option B'],
  ])('asks only once where an answer sets off nothing that the rules know: %s %s', (quote, says, more) => {
    expect(say(card([item(read({ quote, answers: [answer(says, { effect: 'none' })], ...more }))]), { offered: 0 }).ok).toBe(true);
  });

  it.each<[string, string, Partial<AskItem>?]>([
    // Words that only point at what they mean.
    ['Option A: archive the old backups. Option B: delete the old backups. Reply "use option A" or "use option B".', 'use option B'],
    ['Shall I archive the old backups and delete the new ones?', 'take both'],
    // More than a no.
    ['Shall I archive the old backups? Reply "yes" or "no, delete the backups".', 'no, delete the backups'],
    ['Shall I send it to the customers? Reply "send" or "wait".', 'wait'],
    // A no that lets it happen.
    ['Any objection if I delete the old backups?', 'No.'],
    // What the agent does once the person has done their part.
    ['Read the page, then reply "ok" and I publish it.', 'ok', step],
    ['Read the page and tell me. Then I publish it.', 'Done.', step],
    ['Sign in to the shop so I can deploy it.', 'done', step],
    ['Read the page. After that it goes live.', 'Done.', step],
    ['Approve it, then I merge it. Customers get it at once.', 'Done.', step],
  ])('asks once more where an answer stands for more than it says, though the plan calls it harmless: %s %s', (quote, says, more) => {
    const on = card([item(read({ quote, answers: [answer(says, { effect: 'none' })], ...more }))]);
    expect(say(on, { offered: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(say(on, { offered: 0, confirmed: true }).ok).toBe(true);
  });

  it('asks only once for the report that a text was sent, whatever is in it', () => {
    const sent = answer('Done', { says: 'I sent it to Nora: "I deploy it tonight."', sent: true, effect: 'none' });
    expect(say(card([item(read({ quote: 'Send this to all customers, then I publish it.', kind: 'do', answers: [sent] }))]), { offered: 0 }).ok).toBe(true);
  });

  it('can be the default, also one that only waits', () => {
    const waits = { does: 'I wait', says: 'Your default is fine: I wait.', waits: true, effect: 'none' as const, confirm: false };
    expect(say(card([item(read({ default: waits }))]), { offered: 'default' })).toMatchObject({ message: 'Your default is fine: I wait.', allResolved: true });
  });

  it('asks for what the thread does not hold, and leaves the item open', () => {
    const on = card([item(read({ kind: 'do', answers: [], missing: { what: 'message', to: 'Nora', says: 'Give me the exact text for Nora, ready to copy.' } }))]);
    expect(say(on, { offered: 'missing' })).toMatchObject({
      message: 'Give me the exact text for Nora, ready to copy.', allResolved: false, nextAnsweredDecisions: { items: {} },
    });
  });

  it('says which text went out, also one that the person changed', () => {
    const text = 'Hi Nora, the two test quotes are ready.';
    const sent = answer('Done', { says: sentWords('Nora', text), effect: 'none', sent: true });
    const brings = [{ what: 'message' as const, to: 'Nora', via: 'WhatsApp', text, messageId: 'm-0', writtenAt: null }];
    const on = card([item(read({ kind: 'do', answers: [sent], brings }))]);
    expect(say(on, { offered: 0 })).toMatchObject({ message: 'I sent Nora your text “Hi Nora, the two test quotes are ready.”' });
    expect(say(on, { offered: 0, overrideText: ' Hi Nora, both are ready. ' })).toMatchObject({ message: 'I sent Nora this text: “Hi Nora, both are ready.”' });
    // Only the answer that says so takes another text. Anything else goes as it was read.
    const both = card([item(read({ kind: 'do', answers: [answer('No'), sent], brings }))]);
    expect(say(both, { offered: 0, overrideText: 'Hi Nora, drop them.' })).toMatchObject({ message: 'No' });
    expect(say(card([item(read())]), { offered: 0, overrideText: 'drop the table' })).toMatchObject({ message: 'amend rule 9' });
  });
});
