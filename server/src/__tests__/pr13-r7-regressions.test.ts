import { describe, expect, it } from 'vitest';
import { Store } from '../db.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore, closureOf, emptyEvidence, noteWindow, onRun, replyCovers } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
  id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
});
const progress = (count: number, fromMinute: number) => Array.from({ length: count }, (_, i): Message => ({
  id: 'progress-' + i, role: 'assistant', text: 'Still working, step ' + i,
  updatedAt: new Date(BASE + fromMinute * 60_000 + (i + 1) * 1000).toISOString(), createdBy: 'agent',
}));

describe('Paired-machine asks after Codex R7', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';
  const cardId = (askId: string) => `@${ENV}/${THREAD}/${askId}`;

  function machine() {
    const store = new Store(':memory:');
    const asks = new EnvironmentAskStore(store.db);
    const config = {
      t3EnvironmentId: 'this-device',
      workspaces: [{ id: 'alpha', label: 'alpha', threadTitlePatterns: ['layout'], commsFilePatterns: [], trackerSources: [] }],
    } as unknown as RuntimeConfig;
    const adapter = {
      host: { id: ENV, name: 'Studio', kind: 'desktop', activeRoute: 'tailnet', linkOut: null, enabled: true, addedAt: at(0) },
      status: 'online',
    } as unknown as T3HostAdapter;
    const aggregate = new EnvironmentAggregator(config, asks, store);
    aggregate.attach(adapter);
    return { asks, aggregate };
  }
  const failedRow = (overrides: Partial<ShellThread> = {}): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'failed', providerInstanceId: 'provider', modelSelection: { model: 'model-1' },
    updatedAt: at(5), createdBy: 'user', latestVisibleMessage: null, ...overrides,
  });

  it('keeps through trimming a person\'s answer written after an ask\'s own moment, so a same-moment answer reads as final', () => {
    const q = said('q', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait', 0);
    const messages = [said('note', 'user', 'Use the wide layout.', 0), q, said('same-moment', 'user', 'Blue.', 0),
      said('answer', 'user', 'Make it navy.', 1), ...progress(200, 1)];
    const evidence = emptyEvidence();
    noteWindow(evidence, messages);
    expect(evidence.marks.map((m) => m.id).slice(0, 4)).toEqual(['note', 'q', 'same-moment', 'answer']);
    expect(closureOf({ kind: 'closing', askId: 'q', askAt: q.updatedAt }, evidence)).toMatchObject({ answered: true, tie: false });
  });

  // T3 may list a thread's runs newest first or oldest first.
  for (const order of ['newest first', 'oldest first'] as const) {
    it(`keeps the start of the thread's latest run when T3 lists more than a hundred runs ${order}`, () => {
      const { asks, aggregate } = machine();
      aggregate.update(ENV, { type: 'snapshot', threads: [failedRow({ latestRunId: 'run-102' })] });
      const runs = Array.from({ length: 102 }, (_, i) => ({ id: 'run-' + (i + 1), status: 'failed',
        startedAt: new Date(BASE + i * 1000).toISOString() }));
      aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
        messages: [said('older', 'assistant', 'Starting the build', 0)], runtimeRequests: [],
        runs: order === 'newest first' ? [...runs].reverse() : runs,
      } });
      expect(asks.get(cardId('failed:run-102'))?.content).toMatchObject({ runId: 'run-102', runStartedAt: runs[101].startedAt });
    });
  }

  it('never takes a report that names no run for a run the thread list names by its ID alone', () => {
    const mark = { runId: null, at: Date.parse(at(3)) };
    expect(onRun(mark, { id: 'run-2', startedAt: null })).toBe(false);
    expect(onRun(mark, { id: 'run-2', startedAt: at(2) })).toBe(true);
    expect(onRun(mark, { id: 'run-2', startedAt: at(4) })).toBe(false);
    expect(onRun({ ...mark, runId: 'run-2' }, { id: 'run-2', startedAt: null })).toBe(true);
    // A thread list that names no run at all: any report is on it.
    expect(onRun(mark, { id: null, startedAt: null })).toBe(true);
  });

  it('lets a reply to a run\'s placeholder answer that run\'s report, never a newer run\'s', () => {
    const placeholder = { askId: 'failed:run-1', askAt: at(3), content: { runId: 'run-1', runStartedAt: at(2) } };
    const runs = [{ id: 'run-1', startedAt: at(2) }, { id: 'run-2', startedAt: at(4) }];
    expect(replyCovers(placeholder, { askId: 'report', askAt: at(3), content: { runId: 'run-1', runStartedAt: at(2) } }, runs)).toBe(true);
    expect(replyCovers(placeholder, { askId: 'report', askAt: at(3), content: { runId: null, runStartedAt: at(2) } }, runs)).toBe(true);
    expect(replyCovers(placeholder, { askId: 'failed:run-2', askAt: at(5), content: { runId: 'run-2', runStartedAt: null } }, runs)).toBe(false);
    expect(replyCovers(placeholder, { askId: 'failed:' + at(4), askAt: at(5), content: { runId: null, runStartedAt: at(4) } }, runs)).toBe(false);
    // A report on no known run, written since the answered run started.
    expect(replyCovers(placeholder, { askId: 'report', askAt: at(3), content: {} }, runs)).toBe(true);
    expect(replyCovers(placeholder, { askId: 'report', askAt: at(1), content: {} }, runs)).toBe(false);
  });
});
