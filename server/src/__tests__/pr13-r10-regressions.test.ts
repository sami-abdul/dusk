import { describe, expect, it } from 'vitest';
import { Store } from '../db.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore, closureOf, emptyEvidence, noteWindow } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
  id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
});

describe('A closed run\'s placeholder and reads older than its report, Codex R10', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';
  const failure = (id: string, minutes: number) => said(id, 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', minutes);
  // The run started at minute 1. A person wrote at minute 2, during the run. The report came at minute 3,
  // and a person's message of its own moment, listed after it, closed the run.
  const note = said('note', 'user', 'Use the wide layout.', 2);
  const report = failure('failed-report', 3);
  const same = said('same-moment', 'user', 'Retry.', 3);
  const tie = { answered: true, by: 'same-moment', tie: true, report: 'failed-report', reportAt: at(3) };

  it('finds no answer after an older copy of the report its answer recorded, and keeps when that report was finished', () => {
    const placeholder = { kind: 'failed' as const, askId: 'failed:' + at(1), askAt: at(3),
      content: { runId: null, runStartedAt: at(1) }, closure: tie };
    const read = (messages: Message[]) => {
      const evidence = emptyEvidence();
      noteWindow(evidence, messages);
      return evidence;
    };
    const stale = { ...report, updatedAt: at(1.5), createdAt: at(1.5) };
    expect(closureOf(placeholder, read([stale, note]))).toBeNull();
    // A person who wrote after the failure answered it all the same, against the report as recorded.
    expect(closureOf(placeholder, read([stale, note, said('later', 'user', 'Retry.', 4)])))
      .toMatchObject({ answered: true, by: 'later', tie: false, report: 'failed-report', reportAt: at(3) });
    // The finished report, and a person's message listed after it, answer the run.
    expect(closureOf(placeholder, read([report, said('after', 'user', 'Retry.', 3)])))
      .toMatchObject({ answered: true, by: 'after', report: 'failed-report', reportAt: at(3) });
  });

  it('never makes final, nor moves back, an answer weighed against a report on the run finished before the one recorded', () => {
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
    const row: ShellThread = {
      id: THREAD, title: 'Build a layout', status: 'failed', providerInstanceId: 'provider', modelSelection: { model: 'model-1' },
      updatedAt: at(3), createdBy: 'user', latestVisibleMessage: null, latestRunStartedAt: at(1), latestUserAuthoredMessageAt: at(3),
    };
    const project = (messages: Message[]) => aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages, runtimeRequests: [], runs: [],
    } });
    const placeholder = () => asks.get('@' + ENV + '/' + THREAD + '/failed:' + at(1));

    aggregate.update(ENV, { type: 'snapshot', threads: [row] });
    project([said('older', 'assistant', 'Starting the build', 1)]);
    expect(placeholder()?.status).toBe('open');
    project([note, report, same]);
    expect(placeholder()).toMatchObject({ status: 'done', closure: tie });
    // A read pruned to the answer alone, then a late read holding an earlier FAILED report on the run and
    // the person's message of minute 2 after it: T3 sent it before the recorded report was finished.
    project([same]);
    project([failure('earlier-report', 1.2), note]);
    expect(placeholder()?.closure).toEqual(tie);
  });
});
