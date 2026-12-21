import { describe, expect, it } from 'vitest';
import { closureOf, emptyEvidence, noteHuman, noteWindow } from '../t3-host/asks.js';
import type { Message } from '../t3-host/types.js';

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
  id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
});

describe('A placeholder filed before its run\'s report was finished, Codex R11', () => {
  // The run started at minute 1, and the thread list first showed it failed at minute 1.5. A person wrote at
  // minute 2. The report was finished at minute 3, and a person's message of its own moment, listed after it,
  // closed the run.
  const note = said('note', 'user', 'Use the wide layout.', 2);
  const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
  const same = said('same-moment', 'user', 'Retry.', 3);
  const stale = { ...report, updatedAt: at(1.5), createdAt: at(1.5) };
  const tie = { answered: true, by: 'same-moment', tie: true, report: 'failed-report', reportAt: at(3) };
  const placeholder = { kind: 'failed' as const, askId: 'failed:' + at(1), askAt: at(1.5),
    content: { runId: null, runStartedAt: at(1) }, closure: tie };
  const read = (messages: Message[], humanAt?: string) => {
    const evidence = emptyEvidence();
    noteWindow(evidence, messages);
    noteHuman(evidence, humanAt);
    return evidence;
  };

  it('weighs its answer from when the report was finished, as recorded, never from the thread list\'s earlier time', () => {
    // A message written before the report was finished answers nothing here: beside an older copy of the
    // report, beside no copy, or listed before the finished report.
    for (const messages of [[stale, note], [note, same], [note, same, report]]) expect(closureOf(placeholder, read(messages))).toBeNull();
    // The finished report and a message of its own moment listed after it still answer the run.
    expect(closureOf(placeholder, read([note, report, same]))).toMatchObject({ answered: true, by: 'same-moment', tie: true });
    // A person who wrote after the report answered the run, against the report as recorded, and so does a
    // thread list that says a person wrote since.
    expect(closureOf(placeholder, read([stale, note, said('later', 'user', 'Retry now.', 4)])))
      .toMatchObject({ answered: true, by: 'later', tie: false, report: 'failed-report', reportAt: at(3) });
    expect(closureOf(placeholder, read([stale, note], at(4)))).toMatchObject({ answered: true, by: null, tie: false, reportAt: at(3) });
    // With no answer recorded, the placeholder is weighed from the thread list's time, as before.
    expect(closureOf({ ...placeholder, closure: null }, read([note]))).toMatchObject({ answered: true, by: 'note' });
  });
});
