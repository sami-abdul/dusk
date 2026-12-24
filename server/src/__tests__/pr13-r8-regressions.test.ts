import { describe, expect, it } from 'vitest';
import { Store } from '../db.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore, laterHuman, markOf, replyCovers } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
  id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
});

describe('Paired-machine asks after Codex R8', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';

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
  const idleRow = (overrides: Partial<ShellThread> = {}): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'completed', providerInstanceId: 'provider', modelSelection: { model: 'model-1' },
    updatedAt: at(5), createdBy: 'user', latestVisibleMessage: null, ...overrides,
  });

  it('keeps the start of a run T3 reports active late, when the run cache is full of runs that started after it', () => {
    const { aggregate } = machine();
    aggregate.update(ENV, { type: 'snapshot', threads: [idleRow()] });
    const runs = Array.from({ length: 100 }, (_, i) => ({ id: 'run-' + (i + 1), status: 'completed',
      startedAt: new Date(BASE + (i + 1) * 1000).toISOString() }));
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [said('older', 'assistant', 'Starting the build', 0)], runtimeRequests: [], runs,
    } });
    expect(aggregate.lookup(ENV, THREAD)?.runStarts.size).toBe(100);
    // Run 0 started before every run the cache holds, and T3 says it is running only now.
    aggregate.update(ENV, { type: 'run.updated', threadId: THREAD, run: { id: 'run-0', status: 'running', startedAt: at(0) } });
    const state = aggregate.lookup(ENV, THREAD);
    expect(state?.row.activeRunId).toBe('run-0');
    expect(state?.runStarts.get('run-0')).toBe(at(0));
    expect(state?.runStarts.size).toBe(100);
  });

  it('lets a reply to a failure on no known run answer no ask that names a run, and none filed for a later moment', () => {
    const unnamed = { askId: 'failed:run', askAt: at(3), content: { runId: null, runStartedAt: null } };
    const runs = [{ id: 'run-2', startedAt: at(4) }];
    // An ask that names its run, by its ID, or by a start that T3's run list gives an ID for.
    expect(replyCovers(unnamed, { askId: 'failed:run-2', askAt: at(5), content: { runId: 'run-2', runStartedAt: at(4) } }, runs)).toBe(false);
    expect(replyCovers(unnamed, { askId: 'failed:run-2', askAt: at(3), content: { runId: 'run-2', runStartedAt: null } }, runs)).toBe(false);
    expect(replyCovers(unnamed, { askId: 'failed:' + at(4), askAt: at(3), content: { runId: null, runStartedAt: at(4) } }, runs)).toBe(false);
    // Asks on no known run: those of the same moment or earlier, never a later one.
    expect(replyCovers(unnamed, { askId: 'report', askAt: at(3), content: {} }, runs)).toBe(true);
    expect(replyCovers(unnamed, { askId: 'report', askAt: at(2), content: {} }, runs)).toBe(true);
    expect(replyCovers(unnamed, { askId: 'report', askAt: at(6), content: {} }, runs)).toBe(false);
    expect(replyCovers(unnamed, { askId: 'failed:other', askAt: at(6), content: {} }, runs)).toBe(false);
  });

  it('finds no later answer in a read that holds only an older or a streaming copy of the ask', () => {
    const q = said('q', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait', 2);
    const note = said('note', 'user', 'Use the wide layout.', 1);
    const ask = { askId: 'q', askAt: q.updatedAt, closure: { answered: true, by: 'same-moment', tie: true } };
    expect(laterHuman([{ ...q, text: 'Thinking', streaming: true, updatedAt: at(0), createdAt: at(0) }, note].map((m) => markOf(m)), ask)).toBeNull();
    expect(laterHuman([{ ...q, updatedAt: at(0), createdAt: at(0) }, note].map((m) => markOf(m)), ask)).toBeNull();
    // The finished ask itself, then a person's message written strictly later.
    expect(laterHuman([q, said('answer', 'user', 'Make it navy.', 3)].map((m) => markOf(m)), ask)?.id).toBe('answer');
  });
});
