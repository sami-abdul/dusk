import { describe, expect, it } from 'vitest';
import { closing, FILES, finishedRun, minute, ORDER, REPORT, RUN, wrote } from '../../__tests__/finished-run.js';
import { firstLook, type Known } from './first-look.js';

type Ending = Parameters<typeof finishedRun>[0];
/** What the first look finds when T3 is asked an hour after the thread began. The person wrote there at minute 0. */
const look = (more: Ending = {}, { now = 60, ...known }: Partial<Known> & { now?: number } = {}) =>
  firstLook(finishedRun(more), { threadId: 'thread-1', wroteAt: Date.parse(minute(0)), pieceAt: -Infinity, ...known }, Date.parse(minute(now)));
const report = (text: string, more: object = {}) => wrote('report', 'assistant', text, 10, more);
const PULL = 'https://github.com/northwind/app/pull/7';
const pull = (source: string, linkedAt: number) => ({ url: PULL, source, linkedAt: minute(linkedAt) });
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
    ['it only sounds done', { messages: [ORDER, report('All done, everything is finished!')] }],
    ['it wrote something after that', { messages: [ORDER, report(REPORT), wrote('more', 'assistant', 'One more look at the menu.', 11)] }],
    ['the person wrote since', { messages: [ORDER, report(REPORT), wrote('next', 'user', 'And the menu?', 12, { runId: 'run-2' })], runs: [RUN, { id: 'run-2', status: 'running' }] }],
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
    // The same time, as T3 writes no other.
    expect(look({ messages: [ORDER, { ...older, createdAt: '2026-12-24T14:05:00+05:00' }, report(REPORT)] })).toMatchObject({ messageId: 'report' });
  });

  it('counts what the person said while the agent was at work as a part of the order', () => {
    expect(look({ messages: [ORDER, wrote('also', 'user', 'The menu too, please.', 5), report(REPORT)] }, { wroteAt: Date.parse(minute(5)) })).toMatchObject({ messageId: 'report' });
  });

  it.each(['created', 'agent'])('takes a pull request that the run opened or linked, and its page for the link (%s)', (source) => {
    expect(look({ checkpoints: [], pullRequests: [pull('manual', 6), pull(source, 5)] })).toMatchObject({ url: PULL });
  });

  it('goes by how many files there are when T3 sends only a part of them', () => {
    expect(look({ checkpoints: [{ ...NO_FILES, filesTotal: { count: 400 } }] })).toMatchObject({ messageId: 'report' });
  });

  it('asks again while T3 has yet to say how the run ended, or what it changed', () => {
    expect(look({ runs: [{ ...RUN, status: 'running', completedAt: null }], checkpoints: [] }, { now: 11 })).toBe('later');
    expect(look({ checkpoints: [] }, { now: 11 })).toBe('later');
    expect(look({ checkpoints: [] }, { now: 21 })).toBeNull();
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

  it('has not finished it when the last of them runs still, and has when that one failed', () => {
    const goesOn = { ...RUN_2, status: 'running', completedAt: null };
    expect(look(twoRuns(REPORT, THANKS, [FILES], { runs: [RUN, goesOn] }))).toBe('later');
    expect(look(twoRuns(REPORT, THANKS, [FILES], { runs: [RUN, { ...RUN_2, status: 'failed' }] }))).toMatchObject({ messageId: 'report' });
  });

  it('keeps the report of the work when it says after that that there was nothing to do', () => {
    expect(look(twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }]))).toMatchObject({ messageId: 'report', at: minute(10) });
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

  it('leaves to the plan what the plan has read', () => {
    const more = twoRuns(REPORT, THANKS, [FILES, { ...NO_FILES, runId: 'run-2' }]);
    expect(look(more, { readTo: 'report' })).toBeNull();
    expect(look(twoRuns(REPORT, REPORT, [FILES, { ...FILES, runId: 'run-2' }]), { readTo: 'report' })).toMatchObject({ messageId: 'report-2' });
  });
});
