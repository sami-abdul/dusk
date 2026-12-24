import { describe, expect, it } from 'vitest';
import { Store } from '../db.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const ENV = 'workstation-alpha';
const THREAD = 'same-thread';

/** A paired machine's feed, whose thread failed twice. */
function machine() {
  const store = new Store(':memory:');
  const asks = new EnvironmentAskStore(store.db);
  const config = { t3EnvironmentId: 'this-device', workspaces: [] } as unknown as RuntimeConfig;
  const adapter = {
    host: { id: ENV, name: 'Studio', kind: 'desktop', activeRoute: 'tailnet', linkOut: null, enabled: true, addedAt: at(0) },
    status: 'online',
  } as unknown as T3HostAdapter;
  const aggregate = new EnvironmentAggregator(config, asks, store);
  aggregate.attach(adapter);
  return aggregate;
}

describe('A failed run\'s card takes no words from another run\'s report', () => {
  const report = (runId: string | null): Message => ({
    id: 'run-1-report', role: 'assistant', text: 'FAILED\nNeeds operator: Check the build\nDefault: retry',
    updatedAt: at(3), createdAt: at(3), createdBy: 'agent', runId,
  });
  const row = (latestVisibleMessage: Message, more: Partial<ShellThread>): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'failed', providerInstanceId: 'provider', modelSelection: { model: 'model-1' },
    updatedAt: at(5), createdBy: 'user', latestVisibleMessage, ...more,
  } as ShellThread);
  const words = (aggregate: EnvironmentAggregator) => aggregate.feed().cards.map((c) => [c.id, c.summary, c.body]);
  const placeholder = (suffix: string) => '@' + ENV + '/' + THREAD + '/failed:' + suffix;

  it('when the report names run-1 and the thread list names run-2', () => {
    const aggregate = machine();
    aggregate.update(ENV, { type: 'snapshot', threads: [row(report('run-1'), { latestRunId: 'run-2' })] });
    expect(words(aggregate)).toEqual([[placeholder('run-2'), 'The run stopped', 'The run stopped']]);
    expect(aggregate.feed().workstreams.map((w) => w.blockedOnMeSummary)).toEqual([['The run stopped']]);
  });

  it('when the report names no run and was written before run-2 started', () => {
    const aggregate = machine();
    aggregate.update(ENV, { type: 'snapshot', threads: [row(report(null), { latestRunId: 'run-2', latestRunStartedAt: at(4) })] });
    expect(words(aggregate)).toEqual([[placeholder('run-2'), 'The run stopped', 'The run stopped']]);
  });

  it('and keeps the words of a report on its own run', () => {
    const aggregate = machine();
    aggregate.update(ENV, { type: 'snapshot', threads: [row(report('run-1'), { latestRunId: 'run-1' })] });
    expect(words(aggregate)).toEqual([['@' + ENV + '/' + THREAD + '/run-1-report', 'Check the build', report('run-1').text]]);
  });
});
