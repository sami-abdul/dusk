import { describe, expect, it } from 'vitest';
import { closing, FILES, finishedRun, minute, ORDER, REPORT, RUN, wrote } from '../../__tests__/finished-run.js';
import { firstLook } from './first-look.js';

/** What the first look finds when T3 is asked an hour after the thread began, or in this minute of it. */
const look = (more: Parameters<typeof finishedRun>[0], now = 60) => firstLook(finishedRun(more), 'thread-1', Date.parse(minute(now)));
const report = (text: string, more: object = {}) => wrote('report', 'assistant', text, 10, more);
const pull = (source: string, linkedAt: number) => ({ url: 'https://github.com/northwind/app/pull/7', source, linkedAt: minute(linkedAt) });

describe('what the first look finds without a plan', () => {
  it('finds work that the person ordered, that is done and that changed files', () => {
    expect(look({})).toEqual({ messageId: 'report', at: minute(10), text: REPORT, url: null });
  });

  it.each<[string, Parameters<typeof finishedRun>[0]]>([
    ['the agent goes on', { messages: [ORDER, report(closing('RUNNING'))] }],
    ['it needs the person', { messages: [ORDER, report(closing('NEEDS YOU', 'pick a colour'))] }],
    ['it says done and still needs something', { messages: [ORDER, report(closing('DONE', 'pick a colour'))] }],
    ['it only sounds done', { messages: [ORDER, report('All done, everything is finished!')] }],
    ['it wrote something after that', { messages: [ORDER, report(REPORT), wrote('more', 'assistant', 'One more look at the menu.', 11)] }],
    ['the person wrote since', { messages: [ORDER, report(REPORT), wrote('next', 'user', 'And the menu?', 12, { runId: 'run-2' })], runs: [RUN, { id: 'run-2', status: 'running' }] }],
    ['the person wrote meanwhile, for the run after this one',
      { messages: [ORDER, wrote('next', 'user', 'And the menu?', 5, { runId: 'run-2' }), report(REPORT)], runs: [RUN, { id: 'run-2', status: 'queued' }] }],
    ['another agent ordered it', { messages: [{ ...ORDER, createdBy: 'agent', senderThreadId: 'thread-2' }, report(REPORT)] }],
    ['a schedule ordered it', { messages: [{ ...ORDER, scheduledTaskId: 'every-morning' }, report(REPORT)] }],
    ['T3 does not say who ordered it', { messages: [report(REPORT)] }],
    ['T3 does not say in which run it was written', { messages: [ORDER, report(REPORT, { runId: null })] }],
    ['the run was taken back', { runs: [{ ...RUN, status: 'rolled_back' }] }],
    ['the run failed after it', { runs: [{ ...RUN, status: 'failed' }] }],
    ['no file changed', { checkpoints: [{ ...FILES, files: [] }] }],
    ['T3 could not look at the files', { checkpoints: [{ ...FILES, status: 'error' }] }],
    ['the files changed in an earlier run', { checkpoints: [{ ...FILES, runId: 'run-0' }] }],
    ['the person linked the pull request', { checkpoints: [], pullRequests: [pull('manual', 5)] }],
    ['the pull request is from before', { checkpoints: [], pullRequests: [pull('created', -5)] }],
  ])('finds nothing when %s', (_when, more) => {
    expect(look(more)).toBeNull();
  });

  it('counts what the person said while the agent was at work as a part of the order', () => {
    expect(look({ messages: [ORDER, wrote('also', 'user', 'The menu too, please.', 5), report(REPORT)] })).toMatchObject({ messageId: 'report' });
  });

  it.each(['created', 'agent'])('takes a pull request that the run opened or linked for a change, and its page for the link (%s)', (source) => {
    expect(look({ checkpoints: [], pullRequests: [pull('manual', 6), pull(source, 5)] })).toMatchObject({ url: 'https://github.com/northwind/app/pull/7' });
  });

  it('goes by how many files there are when T3 sends only a part of them', () => {
    expect(look({ checkpoints: [{ ...FILES, files: [], filesTotal: { count: 400 } }] })).toMatchObject({ messageId: 'report' });
  });

  it('asks again while T3 has yet to say how the run ended, or what it changed', () => {
    expect(look({ runs: [{ ...RUN, status: 'running', completedAt: null }], checkpoints: [] }, 11)).toBe('later');
    expect(look({ checkpoints: [] }, 11)).toBe('later');
    expect(look({ checkpoints: [] }, 21)).toBeNull();
  });
});
