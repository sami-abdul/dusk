import { describe, expect, it } from 'vitest';
import { closing, FILES, finishedRun, minute, ORDER, REPORT, RUN, wrote } from '../../__tests__/finished-run.js';
import { firstLook, type Known } from './first-look.js';

type Ending = Parameters<typeof finishedRun>[0];
/** What the first look finds when T3 is asked an hour after the thread began. The person wrote there at minute 0. */
const look = (more: Ending = {}, { now = 60, ...known }: Partial<Known> & { now?: number } = {}) =>
  firstLook(finishedRun(more), { threadId: 'thread-1', wroteAt: Date.parse(minute(0)), pieceAt: -Infinity, ...known }, Date.parse(minute(now)));
const report = (text: string, more: object = {}) => wrote('report', 'assistant', text, 10, more);
const PULL = 'https://github.com/northwind/app/pull/7';
const pull = (source: string, linkedAt: number, url = PULL) => ({ url, source, linkedAt: minute(linkedAt) });
/** T3 looked at the folder of the thread after the run, and nothing had changed there. */
const NO_FILES = { ...FILES, files: [] };

/** The run after the first one, that the message of another agent began. It ended at minute 30. */
const THEIRS = { ...wrote('theirs', 'user', 'The build is green.', 20, { runId: 'run-2' }), createdBy: 'agent', senderThreadId: 'thread-2' };
const RUN_2 = { id: 'run-2', status: 'completed', startedAt: minute(20), completedAt: minute(30), userMessageId: 'theirs' };
const second = (text: string, more: object = {}) => wrote('report-2', 'assistant', text, 30, { runId: 'run-2', ...more });
const THANKS = `Thanks, nothing to do.\n\n${closing('DONE')}`;
const twoRuns = (first: string, last: string, checkpoints: object[], more: Ending = {}): Ending =>
  ({ messages: [ORDER, report(first), THEIRS, second(last)], runs: [RUN, RUN_2], checkpoints, ...more });

describe('what the first look finds without a plan', () => {
  it('finds work that the agent says is done and that changed files', () => {
    expect(look()).toEqual({ messageId: 'report', at: minute(10), text: REPORT, url: null });
  });

  it.each<[string, Ending]>([
    ['the agent goes on', { messages: [ORDER, report(closing('RUNNING'))] }],
    ['it needs the person', { messages: [ORDER, report(closing('NEEDS YOU', 'pick a colour'))] }],
    ['it says done and still needs something', { messages: [ORDER, report(closing('DONE', 'pick a colour'))] }],
    ['it says so in a list', { messages: [ORDER, report('The new price is ready.\n\nDONE\n- Needs operator: approve the new price\n- Default: none')] }],
    ['it says so on the lines below', { messages: [ORDER, report('The new price is ready.\n\nDONE\nNeeds operator:\n- Approve the new price\nDefault: none')] }],
    ['it says so below a line in bold', { messages: [ORDER, report('The new price is ready.\n\nDONE\n**Needs operator:**\n\nApprove the new price.\n\n**Default:** none')] }],
    ['only code stands on the lines below', { messages: [ORDER, report('The new price is ready.\n\nDONE\nNeeds operator:\n```\npnpm login\n```\nDefault: none')] }],
    ['it needs nothing and then asks', { messages: [ORDER, report(closing('DONE', 'Nothing now. Which of the two headlines do you prefer?'))] }],
    ['it needs nothing and then wants to hear something', { messages: [ORDER, report(closing('DONE', 'None. Let me know which headline you like.'))] }],
    ['it needs nothing and then needs something', { messages: [ORDER, report(closing('DONE', 'None. I still need your VAT number.'))] }],
    ...['nothing new', 'Nothing urgent.', 'nothing beyond the two above', 'None for the code. The price is still yours to approve.', 'none, only the merge of #12 is left',
      'none. I merge it tonight', 'none until the import has ended', 'No approval yet.', 'none\nApprove https://example.com/shop/pull/7', '\nNothing urgent.\n\n- Pay invoice 12\n- Call Dana about the price',
      'Nothing needs your approval but pricing.', 'Nothing needs your approval excluding pricing.', '\nLanding page: yes/no', '\nNew video: A/B/C',
      '\nNew version: 1.2/1.3', '\nNew version: v1.2.0/v1.3.0.']
      .map((needs): [string, Ending] => [`it needs ${JSON.stringify(needs)}`, { messages: [ORDER, report(closing('DONE', needs))] }]),
    ['a line without a default stands below a blank one', { messages: [ORDER, report('The new price is ready.\n\nDONE\n**Needs operator:**\n\nPay invoice 12')] }],
    ['it only sounds done', { messages: [ORDER, report('All done, everything is finished!')] }],
    ['it wrote something after that', { messages: [ORDER, report(REPORT), wrote('more', 'assistant', 'One more look at the menu.', 11)] }],
    ['the person wrote since', { messages: [ORDER, report(REPORT), wrote('next', 'user', 'And the menu?', 12, { runId: 'run-2' })], runs: [RUN, { id: 'run-2', status: 'running' }] }],
    ['the person wrote since, and T3 has begun no run for it yet', { messages: [ORDER, report(REPORT), wrote('next', 'user', 'And the menu?', 12, { runId: null })] }],
    ['the person wrote meanwhile, for the run after this one',
      { messages: [ORDER, wrote('next', 'user', 'And the menu?', 5, { runId: 'run-2' }), report(REPORT)], runs: [RUN, { id: 'run-2', status: 'queued' }] }],
    ['the run was taken back', { runs: [{ ...RUN, status: 'rolled_back' }] }],
    ['the run failed after it', { runs: [{ ...RUN, status: 'failed' }] }],
    ['no file changed', { checkpoints: [NO_FILES] }],
    ['the person linked the pull request', { checkpoints: [NO_FILES], pullRequests: [pull('manual', 5)] }],
    ['the pull request is from before', { checkpoints: [NO_FILES], pullRequests: [pull('created', -5)] }],
    ['T3 does not say in which run it was written', { messages: [ORDER, report(REPORT, { runId: null })] }],
  ])('finds nothing when %s', (_when, more) => {
    expect(look(more)).toBeNull();
  });

  it('finds nothing when only T3\'s list says that the person wrote since', () => {
    expect(look({}, { wroteAt: Date.parse(minute(11)) })).toBeNull();
  });

  it('goes by the message that the agent began last, also when T3 touched an older one since', () => {
    const older = { ...wrote('step', 'assistant', 'Looking at it.', 5), updatedAt: minute(12) };
    expect(look({ messages: [ORDER, older, report(REPORT)] })).toMatchObject({ messageId: 'report' });
    expect(look({ messages: [ORDER, report(REPORT), older] })).toMatchObject({ messageId: 'report' });
    // The same time, as T3 writes no other.
    expect(look({ messages: [ORDER, { ...older, createdAt: '2026-12-24T14:05:00+05:00' }, report(REPORT)] })).toMatchObject({ messageId: 'report' });
  });

  it('counts what the person said while the agent was at work as a part of the order', () => {
    expect(look({ messages: [ORDER, wrote('also', 'user', 'The menu too, please.', 5), report(REPORT)] }, { wroteAt: Date.parse(minute(5)) })).toMatchObject({ messageId: 'report' });
  });

  it.each(['created', 'agent'])('takes a pull request that the run opened or linked, and its page for the link (%s)', (source) => {
    expect(look({ checkpoints: [], pullRequests: [pull('manual', 6), pull(source, 5)] })).toMatchObject({ url: PULL });
  });

  it('leads to none of two pull requests, unless the report names one of them', () => {
    const pullRequests = [pull('created', 5), pull('created', 6, `${PULL}8`)];
    expect(look({ checkpoints: [], pullRequests })).toMatchObject({ messageId: 'report', url: null });
    expect(look({ checkpoints: [], pullRequests, messages: [ORDER, report(`Look at ${PULL} first.\n\n${closing('DONE')}`)] })).toMatchObject({ url: PULL });
  });

  it('goes by how many files there are when T3 sends only a part of them', () => {
    expect(look({ checkpoints: [{ ...NO_FILES, filesTotal: { count: 400 } }] })).toMatchObject({ messageId: 'report' });
  });

  it('asks again while T3 has yet to say how the run ended, or what it changed', () => {
    expect(look({ runs: [{ ...RUN, status: 'running', completedAt: null }], checkpoints: [] }, { now: 11 })).toBe('later');
    expect(look({ checkpoints: [] }, { now: 11 })).toBe('later');
    expect(look({ checkpoints: [] }, { now: 21 })).toBeNull();
    // It has looked, and nothing had changed.
    expect(look({ checkpoints: [NO_FILES] }, { now: 11 })).toBeNull();
  });
});

describe('the default in the closing block', () => {
  const block = (lines: string) => look({ messages: [ORDER, report(`The start page loads twice as fast now.\n\nDONE\n${lines}`)] });

  it.each([
    'Needs operator: none\nDefault: none', 'Needs operator: Nothing.\nDefault: Nothing', 'Needs operator: none', '', '**Needs operator:** none\n**Default:** -',
    'Needs operator: none\nDefault: none, all of it is merged.', 'Needs operator: none\nDefault: wait', 'Needs operator: none\nDefault: `none`',
    'Needs operator: none\nDefault: no default.', 'Needs operator: No decision needed.\nDefault: none', '- Needs operator: none\n- **Default:** none',
    `Needs operator: none\nDefault: none\nPR ${PULL}, checks green`, 'Needs operator: none\nDefault: none\nPull request: #7', 'Needs operator: none\nDefault: none\nBranch: `feat/faster-start`',
    'Needs operator:\nnone\nDefault:\nnone', `**Needs operator:**\n- none\n**Default:**\n\n${PULL}`, 'Needs operator: none\nDefault: none\nbecause it is live already',
    `Needs operator: none\nPR: ${PULL}`, `Needs operator: none\nDefault: none\nLanding page: ${PULL}`, `Needs operator: none\n\n[Preview](${PULL})\nBranch: feat/faster-start`,
    'Needs operator: No further action needed.\nDefault: none', 'Needs operator: nothing right now\nDefault: none', 'Needs operator: none (merged as #7)\nDefault: none',
    'Needs operator: Nothing needs your approval or input.\nDefault: none', 'Needs operator: none\nReport: notes/1.2/1.3.md\nDefault: none', 'Needs operator: none\nBuild: 1.2/1.3/report.html\nDefault: none',
    `Needs operator: none\nDefault: none\n\nPR ${PULL}, head 1a2b3c4, checks and reviews green`, 'Needs operator: none\nReport: /shop/report.md\nBranch: fix/header\nDefault: none',
  ])('leaves the work done when it names nothing that the agent does next: %j', (lines) => {
    expect(block(lines)).toMatchObject({ messageId: 'report' });
  });

  it.each([
    'Needs operator: Nothing\nDefault: I look at the live page at 12:00 tomorrow, and open the next part if Dana agrees.', 'Needs operator: none\nDefault: merge it tonight',
    'Needs operator: none\nDefault: none until noon, then I look again', 'Default: I go on with the menu.', 'Needs operator: none\nDefault: I go on\nwith the menu.',
    'Needs operator: none\nDefault: wait for the tests\nand merge it then.', 'Needs operator: none\nDefault: stop the old preview', 'Needs operator: none\nDefault: merge it once the tests stay green',
    'Needs operator: none\nDefault: n/a, I merge it tonight once main is green', 'Needs operator: none\nDefault: No default. I look at 12:00 and open the next part.',
    'Needs operator: No decision needed\nDefault: wait until the tests are green, then merge it', '- Needs operator: none\n- Default: I publish it at 18:00',
    'Needs operator: none\nDefault: none\nI merge it at 18:00 once main is green.', `Needs operator: none\nDefault: none\nPR ${PULL}, I merge it tonight`,
    'Needs operator: none\nDefault: none\nPR: #7\nI look at the live page at 12:00.', '**Needs operator:** none\n**Default:**\n- I merge it at 18:00.', 'Needs operator: none\nDefault:\n\nmerge it tonight',
    'Needs operator: none\nProposed default: I merge it tonight', 'Needs operator: none\nDefault: none\nPR #7: merge on green', 'Needs operator: none\nDefault: none\nMerging #7 on green.', `Needs operator: none\nDefault: none\nMerging ${PULL} on green.`,
  ])('says that the agent goes on: %j', (lines) => {
    expect(block(lines)).toBeNull();
  });
});

describe('a question beside the closing block', () => {
  const said = (above: string, below = '') => look({ messages: [ORDER, report(`${above}\n\n${closing('DONE')}${below}`)] });

  it.each([
    'The new page is ready. Should I delete the old one, or keep it?', 'The new page is ready.\n\nWhich of the two headlines do you prefer?', 'The new page is ready. I need your VAT number for the footer.',
    'The new page is ready. Shall I merge it?', 'The new page is ready. Can you have a look? And should the old one stay?', 'The new page is ready. Try both headlines and tell me which one you prefer.',
    'The new page is ready. Once you have looked at it, I will merge it.', 'The new page is ready. Test it and tell me when I can merge it.',
    'The new page is ready. Can you review the letter and send it to the bank?', 'The new page is ready. Please test it, and then add the prices.',
    'The new page is ready. Can you review the letter and if it is fine send it to the bank?', 'The new page is ready. Can you review the letter and, if it is fine, send it to the bank?', 'The new page is ready. Have a look and invite Dana.',
    'The new page is ready. Can you review and merge the pull request?', 'The new page is ready. Have a look and tell me the price you want.',
  ])('keeps the work from being done: %j', (text) => {
    expect(said(text)).toBeNull();
    expect(said('The new page is ready.', `\n\n${text}`)).toBeNull();
  });

  it.each([
    'The new page is ready. I can also do the menu, if you like.', 'The new page is ready. Do you want me to do the menu too?', 'You asked whether the page can be faster. It is twice as fast now.',
    'Why was it slow? Because it loaded every picture. That is over.', '```\nShould I delete it?\n```\nThat question is gone from the new page.',
    // The look is what finished work waits for.
    'The new page is ready. Can you have a look?', 'The new page is ready. Please review the pull request.', 'The new page is ready. Does it look right to you?', 'The new page is ready. What do you think?',
    'The new page is ready. Try it on your phone and tell me what you think.', 'The new page is ready. Please look at the header and the footer, and check whether they fit.', 'The new page is ready. I am waiting for your review.', 'The new page is ready. Is this what you had in mind?',
  ])('leaves it done when that asks for nothing but a look: %j', (text) => {
    expect(said(text)).toMatchObject({ messageId: 'report' });
    expect(said('The new page is ready.', `\n\n${text}`)).toMatchObject({ messageId: 'report' });
  });

  it.each(['Which day fits?', 'Say which headline you like', '- Approve the new price\n- The old one goes on Monday', 'Please review the letter and send it to the bank.'])('keeps the work from being done below the default too: %j', (text) => {
    expect(said('The new page is ready.', `\n\n${text}`)).toBeNull();
    expect(said('The new page is ready.', `\n${text}`)).toBeNull();
  });

  it('counts for nothing in a draft for somebody else', () => {
    expect(look({ messages: [ORDER, report(`The new page is ready.\n\n**Draft for Dana, email**\n\nHi Dana, which headline do you prefer?\n\n${closing('DONE')}`)] })).toMatchObject({ messageId: 'report' });
  });
});

describe('what the report itself names to look at', () => {
  const NAMED = `The start page is on ${PULL}.\n\n${closing('DONE')}`;

  it.each<[string, Ending]>([
    ['T3 could not look at the files', { checkpoints: [{ ...NO_FILES, status: 'missing' }] }],
    ['no file changed in the folder of the thread', { checkpoints: [NO_FILES] }],
    ['T3 has not looked yet', { checkpoints: [] }],
    ['T3 names no run', { runs: [], checkpoints: [] }],
  ])('counts when %s', (_when, more) => {
    expect(look({ ...more, messages: [ORDER, report(NAMED)] }, { now: 11 })).toMatchObject({ messageId: 'report', url: PULL });
  });

  it('counts when T3 does not say in which run it was written', () => {
    expect(look({ messages: [ORDER, report(NAMED, { runId: null })], checkpoints: [] })).toMatchObject({ messageId: 'report', url: PULL });
  });

  it.each(['missing', 'error', 'stale'])('decides alone when T3 could not look at the files (%s)', (status) => {
    expect(look({ checkpoints: [{ ...NO_FILES, status }] })).toBeNull();
  });
});

describe('an agent that went on in several runs', () => {
  it('has finished its work, whoever began the last of them', () => {
    expect(look(twoRuns(closing('RUNNING'), REPORT, [NO_FILES, { ...FILES, runId: 'run-2' }]))).toMatchObject({ messageId: 'report-2' });
    // What the earlier runs changed belongs to the first report that it is done.
    expect(look(twoRuns(closing('RUNNING'), REPORT, [FILES, { ...NO_FILES, runId: 'run-2' }]))).toMatchObject({ messageId: 'report-2' });
    expect(look(twoRuns(closing('RUNNING'), REPORT, [NO_FILES], { pullRequests: [pull('agent', 5)] }))).toMatchObject({ messageId: 'report-2', url: PULL });
  });

  it('has not finished it when the newest report names a next step, whatever stands in an older one', () => {
    const next = closing('DONE', 'Nothing', 'I look at the live page at 12:00 tomorrow.');
    expect(look(twoRuns(REPORT, next, [FILES, { ...FILES, runId: 'run-2' }]))).toBeNull();
    // What such a report changed is still there to look at once the agent is done.
    expect(look(twoRuns(next, REPORT, [FILES, { ...NO_FILES, runId: 'run-2' }]))).toMatchObject({ messageId: 'report-2' });
  });

  it('is asked about again while T3 has yet to look at the files of the last run', () => {
    expect(look(twoRuns(closing('RUNNING'), REPORT, [NO_FILES]), { now: 31 })).toBe('later');
  });

  it('has not finished it when the last of them runs still, and has when that one failed', () => {
    const goesOn = { ...RUN_2, status: 'running', completedAt: null };
    expect(look(twoRuns(REPORT, THANKS, [FILES], { runs: [RUN, goesOn] }))).toBe('later');
    expect(look(twoRuns(REPORT, THANKS, [FILES], { runs: [RUN, { ...RUN_2, status: 'failed' }] }))).toMatchObject({ messageId: 'report' });
  });

  it('keeps the report of the work when it says after that that there was nothing to do', () => {
    expect(look(twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }]))).toMatchObject({ messageId: 'report', at: minute(10) });
  });

  it('goes by the last report of a run that has two', () => {
    const early = wrote('early', 'assistant', closing('DONE'), 5);
    expect(look({ messages: [ORDER, early, report(REPORT)] })).toMatchObject({ messageId: 'report' });
    // The first one was a piece of its own, as the plan can say of a message in the middle of a run.
    expect(look({ messages: [ORDER, early, report(REPORT)] }, { pieceAt: Date.parse(minute(5)) })).toMatchObject({ messageId: 'report' });
  });

  it('counts nothing twice', () => {
    const more = twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }], { pullRequests: [pull('agent', 5)] });
    expect(look(more, { pieceAt: Date.parse(minute(10)) })).toBeNull();
    // T3 sends only the newest part of a thread, and the first report is out of it.
    expect(look({ ...more, messages: [THEIRS, second(THANKS)] }, { pieceAt: Date.parse(minute(10)) })).toBeNull();
  });

  it('counts nothing from before the last words of the person', () => {
    const more = twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }]);
    expect(look(more, { wroteAt: Date.parse(minute(15)) })).toBeNull();
    expect(look({ ...more, messages: [THEIRS, second(THANKS)] }, { wroteAt: Date.parse(minute(15)) })).toBeNull();
  });

  it('counts nothing of a run that was at work when the person wrote, once their words began a run of their own', () => {
    const asked = wrote('asked', 'user', 'How do I open the menu?', 5, { runId: 'run-2' });
    const later = { ...RUN_2, userMessageId: 'asked' };
    const answer = second(`With the button at the top.\n\n${closing('DONE')}`);
    const more: Ending = { messages: [ORDER, asked, report('I am at the start page.'), answer], runs: [RUN, later], pullRequests: [pull('created', 3)] };
    expect(look({ ...more, checkpoints: [FILES, { ...NO_FILES, runId: 'run-2' }] })).toBeNull();
    // What their own run made counts, and so does a run that they only told something more.
    expect(look({ ...more, checkpoints: [FILES, { ...FILES, runId: 'run-2' }] })).toMatchObject({ messageId: 'report-2', url: null });
    expect(look({ ...more, messages: [ORDER, { ...asked, runId: 'run-1' }, report('I am at the start page.'), answer], checkpoints: [FILES, { ...NO_FILES, runId: 'run-2' }] })).toMatchObject({ messageId: 'report-2', url: PULL });
  });

  it('leaves to the plan what the plan has read', () => {
    const more = twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }]);
    expect(look(more, { readTo: 'report' })).toBeNull();
    expect(look(twoRuns(REPORT, REPORT, [FILES, { ...FILES, runId: 'run-2' }]), { readTo: 'report' })).toMatchObject({ messageId: 'report-2' });
  });
});
