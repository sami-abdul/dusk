import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readObjection, readWithObjection } from '../collectors/objection.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { ASKS, OFFERS, REPORTS } from './fixtures/plain-messages.js';

/** What the rule makes of a message: the agent waits, it offers more, or nothing. */
const read = (text: string) => {
  const found = readPlainAsk(text);
  return found ? (found.offer ? 'offer' : 'ask') : 'none';
};
const not = (kind: string, texts: readonly string[]) => texts.filter((text) => read(text) !== kind).map((text) => `${read(text)}: ${text}`);

describe('What an agent asks in plain words', () => {
  it('is found in every way of asking, with and without a question mark', () => {
    expect(not('ask', ASKS.map(([text]) => text))).toEqual([]);
  });

  it('heads the card with the words that ask', () => {
    expect(ASKS.filter(([text, card]) => card && !readPlainAsk(text)?.ask.includes(card)).map(([, card]) => card)).toEqual([]);
  });

  it('names what a list asks for, so that the card can be understood without its message', () => {
    expect(readPlainAsk('To finish the invoice I need:\n\n- the VAT number\n- the address of the client')?.ask)
      .toBe('To finish the invoice I need: the VAT number, the address of the client');
    expect(readPlainAsk('I have a few questions before I start:\n\n1. Is the old shop still open?\n2. **Currency:** euro or dollar. Both work.')?.ask)
      .toBe('Is the old shop still open? Currency: euro or dollar.');
  });

  it('says with a short question what the choices above it are about, and leaves out the choices', () => {
    for (const choices of ['1. `prices`\n2. `price_list`', '- Keep the old name.\n- Use the new name.']) {
      expect(readPlainAsk(`I can rename the table in two ways:\n\n${choices}\n\nWhich one do you want?`)?.ask)
        .toBe('I can rename the table in two ways. Which one do you want?');
    }
    expect(readPlainAsk('- prices\n- price_list\n\nWhich one do you want?')?.ask).toBe('Which one do you want?');
  });

  it('is only an offer once the work is done', () => {
    expect(not('offer', OFFERS)).toEqual([]);
  });

  // Only such an ask counts when the agent went on after it in the same run, or was cut short.
  it('is surely for the person when it speaks to them, and may be the agent\'s own when it does not', () => {
    const sure = (texts: string[]) => texts.map((text) => [text, readPlainAsk(text)?.sure ?? null]);
    const forPerson = ['Monday or Tuesday? Tell me which day you want.', 'Should I publish it now, or wait until Monday?', 'Which one do you prefer?\n\n- blue\n- green',
      'Tell me which date is right and I\'ll send the mail.', 'To go on, I need the VAT number from you.', 'Soll ich weitermachen, oder willst du es erst ansehen?'];
    expect(sure(forPerson)).toEqual(forPerson.map((text) => [text, true]));
    const itsOwn = ['I need the log first.', 'Is the build through?', 'The tests take long. How far are they?', 'Should I look at the log first? Let me see.'];
    expect(sure(itsOwn).filter(([, found]) => found === true)).toEqual([]);
  });

  it('is nothing when the message only tells what somebody else asked', () => {
    expect(not('none', ['The customer wrote: Can you send the invoice again? I sent it.', 'Dana asked in the ticket: Could you make the logo larger? It is larger now.',
      'On the form a visitor commented: Do you ship to Norway?', 'The customer wrote:\n\nCan you send the invoice again? I need it today.\n\nI sent it.',
      'Dana asked two things in the ticket:\n\n1. Could the logo be larger?\n2. Which font is that?\n\nBoth are answered there.'])).toEqual([]);
    expect(['I asked you above: Should the page go online today?', 'I asked you above:\n\nShould the page go online today?',
      'The customer wrote:\n\nCan you send the invoice again?\n\nShould I send it?'].map(read)).toEqual(['ask', 'ask', 'ask']);
  });

  it('is nothing in a report, however much that reads like a question', () => {
    expect(not('none', REPORTS)).toEqual([]);
  });

  // What is right for one sentence has to be right for its neighbours too.
  it('is told apart in whole families of sentences', () => {
    const all = (...parts: string[][]) => parts.reduce((said, words) => said.flatMap((one) => words.map((word) => one + word)), ['I renamed the table. ']);
    expect(not('none', [
      ...all(['No action', 'No further input', 'No change to the API'], [' is needed', ' needed', ' required'], ['', ' from you'],
        ['.', ', the job runs by itself.', ' but keep an eye on the logs.', ' because the job runs by itself.']),
      ...all(['Nothing', 'None of this', 'None of the two changes', 'Neither change'], [' needs your approval', ' needs a decision from you'], ['.', ', so I went ahead.']),
      ...all(["I don't", 'I no longer', "I don't think I"], [' need anything', ' need anything else', ' need your approval'], ['', ' for this'],
        ['.', ' any more.', ' but keep an eye on the logs.']),
    ])).toEqual([]);
    expect(not('ask', [
      ...all(["I don't need anything", "I don't need anything else", 'I need nothing else'], [' from you'],
        [' except the API key.', ' other than the VAT number.', ' apart from your OK.', ', just the VAT number.', ' but the API key.']),
      ...all(['Nothing is merged', "I couldn't finish it", 'None of the pages is live', 'I did not touch the data'],
        [' and I need your OK first.', ', but I need the password from you.', ' because I need your decision on the price.', ', so I need your approval.', ': I need the address from you.']),
      ...all(['It is not deleted. '], ['Should I delete it?', 'Do you want me to go ahead?', 'Which of the two do you want?', 'What should I do with it?', 'Can I drop it?'],
        [' It is still used by the nightly job.', ' There are two of them.', ' No rush.', ' No one uses it.', ' Yes or no is enough.', ' It was added last week.']),
    ])).toEqual([]);
  });

  it('is nothing when a report puts a question to its reader and answers it, wherever that stands', () => {
    const placed = (question: string, answer: string) => [`Done. The page is live and all tests pass. ${question} ${answer}`,
      `## ${question}\n\n${answer}\n\n## What changed\n\nThe header is blue.`, `Done. The page is live.\n\n**${question}**\n${answer}\n\nThe tests pass.`];
    expect(not('none', [
      ...placed('What do you need to do?', 'Restart the app once.'), ...placed('What does this mean for you?', 'You no longer need the old key.'),
      ...placed('What happens when you delete a card?', 'It stays in Closed for a month.'), ...placed('Who can see your data?', 'Only you, on this computer.'),
      ...placed('How do you turn it on?', 'Press the switch in Settings.'), ...placed('Do you have to do anything?', 'Restart it once.'),
      ...placed('Can you undo it?', 'Yes, with git revert.'), ...placed('Why did it fail?', 'The token had run out.'),
      'Done. Postgres or SQLite? SQLite, the data is small.', 'Done. Keep the old file, or delete it? Neither: I moved it to the archive.',
      'Do I need a new server? No, the old one is fast enough. Is it safe? Yes, it only reads.', 'Did it break anything? No. Did all tests run? Yes.',
      'Do I need to restart it? No need, it reloads by itself.', 'Should the cache be cleared? No need to clear it.',
    ])).toEqual([]);
    expect(not('ask', ['## Which one do you want?\n\n- The blue one\n- The red one', '# Shall I go on?\n\nThe next step costs money.',
      '## Should I publish it?\n\nThe page is ready, and nobody has seen it yet.', '**Do you want the small or the large one?**\nThe small one is cheaper.\n\nThe tests pass.'])).toEqual([]);
  });

  it('is an ask when only the person has the answer, whatever the agent writes after it', () => {
    const mix = (questions: string[], after: string[]) => questions.flatMap((question) => after.map((more) => `The page is ready. ${question} ${more}`));
    expect(not('ask', [
      ...mix(['What do you want to do with the old files?', 'When can you send me the logo?', 'Which one should I use?', 'Do you have to keep the logs?', 'Is this the right address?', 'Was that the right file?'],
        ['You can paste it here.', 'You can take your time.', 'There are two of them.', 'I found nothing in the docs.', 'It is the one from the invoice.']),
      ...mix(['What is the name of the new project?', 'Which date goes on the invoice?', 'When is the launch?'], ['The ticket does not say.', "I can't find it in the files.", 'I used a placeholder for now.']),
      ...mix(['Monday or Tuesday?', 'Net or gross?', 'Keep the old file, or delete it?'], ['There is a meeting on Monday.', 'Both are ready.', 'The first one is faster.', 'It depends on you.']),
      ...mix(['Should I merge it now?', 'Which date do you want?'], ['No need to reply before Monday.', 'No need to check the calendar, both are free.', 'No need to hurry.']),
      ...mix(['Should I use the address you mentioned?', 'What should I do with the second logo you mentioned?', 'You asked for a blue button, should the link be blue too?', 'You asked about the price, should I lower it?'],
        ['The old one still works.', 'Both are free.', 'I have not touched it yet.']),
      ...mix(['Should I merge it?', 'Is it OK to drop the column?'], ['Yes: I do it today. No: I leave it.', '\n\n- **Yes**: I do it today.\n- **No**: I leave it.', '\n\n1. Yes, do it\n2. No, leave it']),
      ...mix(['Should I change anything else before I publish it?', 'Does that make sense, or should I split it?', 'What do you want me to do next: the login or the search?'], ['']),
    ])).toEqual([]);
    expect(not('none', [...mix(['Does that make sense?', 'Is there anything else I can do for you?', "What's next?", 'Any questions or comments?'], ['']),
      ...mix(['You asked whether I should wait?', 'You wanted to know if it is safe?', 'You asked why the build is slow?'], ['I looked it up.', 'It is the same as before.'])])).toEqual([]);
  });

  it('depends on what is still missing, not decided or not begun, and not on what is past', () => {
    const all = (...parts: string[][]) => parts.reduce((said, words) => said.flatMap((one) => words.map((word) => `${one} ${word}`)));
    const need = ['everything I need', 'all the details I need from you', 'what I need to finish it'];
    expect(not('ask', [
      ...all(["I still don't have", "I haven't got", 'I have not received'], need).map((text) => `The invoice is not finished. ${text}.`),
      ...['The decisions for you are not settled yet.', 'Two questions for you are not answered yet.', 'Two questions are still open.', 'One decision is open: whether the old customers keep their price.'],
      ...all(["I didn't publish it", "I haven't sent it", "I couldn't go on"], ['without your approval.', 'before you confirm the address.', 'until you say so.', 'without asking you first.']),
      ...all(['The customer', 'Your colleague'], ['asked for a refund', 'asked me to change the price', 'replied with two dates'], ['and nothing is done yet: should I do it?', ', which is new: do you want that?']),
      ...['The release is not blocked by the tests but by your approval.', 'The deploy waits for your confirmation.', 'I changed nothing. The decision is yours.', "I have not started yet. Let me know if you'd prefer the small or the large one."],
    ])).toEqual([]);
    expect(not('none', [
      ...all(['I have', 'I now have', 'I found'], need).map((text) => `The invoice is finished. ${text}.`),
      ...['All decisions for you are made.', 'Both questions for you have been settled.', 'No question is open.', 'None of the questions is still open.'],
      ...all(["Fixed. I didn't notice it", 'Done. I did not know about the second table', "Done. I couldn't reproduce it"], ['before you pointed it out.', 'until you mentioned it.', 'before you sent the log.']),
      ...["Done. I couldn't start the server until I freed the port.", "Done. I couldn't have done it without your notes.", 'Done. The dialog waits for your answer and closes itself after a minute.', 'Done. The choice is stored in the browser.'],
    ])).toEqual([]);
  });

  // How Claude and Codex ended made-up tasks when nothing told them how to end a message. Kept as they came.
  it('is told apart in the real last messages of agents', () => {
    const endings = JSON.parse(readFileSync(new URL('./fixtures/plain-endings.json', import.meta.url), 'utf8')) as
      { id: string; is: 'ask' | 'offer' | 'none'; text: string }[];
    const ids = (is: string, ...wrong: string[]) => endings.filter((e) => e.is === is && wrong.includes(read(e.text))).map((e) => e.id);
    expect(ids('ask', 'offer', 'none')).toEqual([]);
    expect(ids('none', 'offer', 'ask')).toEqual([]);
    // A quiet card or none is right for an offer. Only one that alerts is not.
    expect(ids('offer', 'ask')).toEqual([]);
  });

  it('fits the first lines of a card and an alert, with the question itself in front of long reasons', () => {
    const reason = 'The two files disagree about the price of the large box, and the notes from last week do not say which one is newer. ';
    expect(readPlainAsk(`${reason}Which one is right?`)?.ask).toBe('Which one is right?');
    expect(readPlainAsk(`Nothing is changed yet. ${'Should I keep the very long list of names that I found in the old folder '.repeat(8)}?`)!.ask.length)
      .toBeLessThanOrEqual(280);
  });

  it.each([
    ['one long line', 'a'.repeat(400_000) + ' Should I go on?'],
    ['many short lines', 'I moved the file and then the next one.\n'.repeat(20_000) + '\nShould I go on?'],
    ['a list of many items', '- one more file\n'.repeat(16_000) + '\nShould I go on?'],
    ['backticks that never end', '`'.repeat(60_000) + '\n\nShould I go on?'],
    ['open brackets and quotes', '["(“'.repeat(40_000) + '\n\nShould I go on?'],
    ['open brackets in the paragraph that asks', `${'['.repeat(2_000)}\n`.repeat(50) + 'Should I go on?'],
    ['many short lists of what it needs', 'To go on I need:\n- a name\n\n'.repeat(8_000) + 'Should I go on?'],
  ])('is read in a moment from %s', (_, text) => {
    const start = performance.now();
    readPlainAsk(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('is found at the end of a message without a single line break, however long', () => {
    const told = 'I moved the old file to the archive and then went on with the next one. ';
    expect([10, 100, 1_000].map((times) => readPlainAsk(told.repeat(times) + 'Should I go on?')?.ask.endsWith('Should I go on?'))).toEqual([true, true, true]);
  });

  it('keeps every ordinary ask intact when the objection fallback is available', () => {
    const endings = JSON.parse(readFileSync(new URL('./fixtures/plain-endings.json', import.meta.url), 'utf8')) as { text: string }[];
    const backup = 'Which region should I use for the backup?';
    const pairs = [
      [backup, 'I will escalate the ticket if I hear nothing from the vendor in 30 minutes.'],
      [backup, 'I will escalate the ticket if I hear nothing further from the vendor in 30 minutes.'],
      [backup, 'Unless you object within 2 hours, I will archive the logs.'],
      ['Which database should I use?', 'I will archive the logs unless you object, but which region do you prefer for the backup?'],
      [backup, 'Is the build green? Unless you object, I will archive the logs.', 'The build is green.'],
      ['I will archive the logs in 30 minutes unless you object. Please confirm the billing address.', 'DONE\nNeeds operator: none'],
      ['Should I publish the report? Unless you object within 2 hours, I will archive the logs.', 'DONE\nNeeds operator: none'],
    ];
    for (const text of [...endings.map((e) => e.text), ...pairs.flat()]) {
      const ordinary = readPlainAsk(text);
      const combined = readWithObjection(text);
      if (ordinary && !ordinary.offer) expect(combined, text).toEqual(ordinary);
      else expect(combined, text).toEqual(readObjection(text) ?? ordinary);
    }
  });

  it.each([
    'if I hear nothing',
    'unless I hear back',
    'unless I hear otherwise',
    "if I don't hear back",
    'if we do not hear otherwise',
    'if no answer',
    'if no reply',
    'if I get no answer',
    'if we receive no reply',
    'if there is no answer',
    "if there's no reply",
  ])('checks who is expected to reply in “%s”', (condition) => {
    for (const source of ['', ' from you']) {
      expect(readObjection(`I will merge it ${condition}${source} by 18:00.`)).toMatchObject({ objectionOnly: true, sure: true });
    }
    for (const source of ['the vendor', 'Sam', 'the build', 'them', 'your team']) {
      expect(readObjection(`I will merge it ${condition} from ${source} by 18:00.`)).toBeNull();
      expect(readObjection(`${condition} from ${source} by 18:00, I will merge it.`)).toBeNull();
    }
  });

  it('only treats the person or an unspecified respondent as able to object', () => {
    for (const condition of ['If I hear nothing by 18:00', 'Unless you object', 'If nobody objects', 'If no one objects',
      'Unless somebody objects', 'Unless anyone objects']) {
      expect(readObjection(`${condition}, I'll merge it.`)).toMatchObject({ objectionOnly: true, sure: true });
    }
    expect(readObjection('I will escalate the ticket if I hear nothing further from the vendor in 30 minutes.')).toBeNull();
    expect(readObjection('If I hear nothing further from you, I will merge from staging.')).toMatchObject({ objectionOnly: true });
    expect(readObjection('If I hear nothing by 18:00 from the vendor, I will escalate.')).toBeNull();
    expect(readObjection('Unless I hear otherwise from you, I will merge from staging.')).toMatchObject({ objectionOnly: true });
    expect(readWithObjection('If you agree, I will merge if I hear nothing from the vendor.')).toMatchObject({ offer: false });
    for (const who of ['the bank', 'Sam', 'the team', 'the program']) {
      expect(readObjection(`I will merge it unless ${who} objects.`)).toBeNull();
    }
  });

  it('finds an agent that will act unless the person objects, leaving no default to approve', () => {
    const archiveSentence = 'Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically.';
    const archive = readObjection(`I found 14 log files older than 30 days. ${archiveSentence}`);
    expect(archive).toMatchObject({ ask: archiveSentence, offer: false, sure: true, objectionOnly: true });

    for (const text of [
      "I'll keep three retries at 13:00 unless you say otherwise.",
      'Unless you stop me within 30 minutes, I will merge the release branch.',
      'I will prune the stale snapshots in 1 hour unless you tell me not to.',
      'Unless you veto this within 2 hours, I will publish the update.',
      'I will ship the patch at 18:00 unless I hear otherwise.',
      'Unless I hear from you within 2 hours, I will archive them to cold storage and delete the local copies.',
      'Unless I hear back within 2 hours, I will archive the old reports.',
      'I will rotate the staging API keys in 30 minutes (unless you object first).',
      "I'll keep monitoring the queue; unless you object within 2 hours, I will delete all stale production backups.",
      "I'll leave the draft untouched for now, and unless you object within 2 hours, I will delete the local copies automatically.",
      "I'll stay on standby, and if I hear nothing in 30 minutes, I will rotate the staging API keys.",
      "I'll be offline for an hour, so unless you object within 2 hours, I will archive them to cold storage and delete the local copies.",
      'I will keep the archive unless you object within 2 hours, and delete the local copies.',
      'If I hear nothing within 2 hours, I will archive the old reports.',
      'I will rotate the keys in 30 minutes if I hear nothing.',
      'If nobody objects in 30 minutes, I will restart the worker.',
      'I will archive the temp files in 1 hour if nobody objects.',
      "I'll keep monitoring the queue unless you object within 2 hours, I will delete all stale production backups.",
      "I'll keep monitoring the queue unless you object within 2 hours, I will publish the update.",
      "I'll keep the archive unless you object within 2 hours, I will delete it.",
      'I will keep the archive unless you object within 2 hours and delete the local copies.',
      "I'll keep monitoring the queue unless you object within 2 hours and I'll delete all stale production backups.",
      'I will keep the archive unless you object and tell me otherwise.',
      'I will delete the local copies, unless you object within 2 hours, in which case I will keep them.',
      'I will delete all stale backups, unless you object within 2 hours; if you do, I will keep them.',
      'I will rotate the staging API keys in 30 minutes, unless you object — if you object, I will leave them as is.',
      'I will delete the local copies unless you object within 2 hours, otherwise I will keep them.',
      'I will delete the local copies unless you object within 2 hours and I will keep the remote archive.',
    ]) {
      expect(readObjection(text), text).toMatchObject({ ask: text, offer: false, sure: true, objectionOnly: true });
    }

    for (const text of ['The deploy fails unless you set the token.', 'It retries by itself unless you turn that off.', "I won't touch it unless you ask."]) {
      expect(readObjection(text)?.objectionOnly).not.toBe(true);
    }
  });
});
