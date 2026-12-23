import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../db.js';
import type { CommsItem, Workstream } from '../types.js';

const at = '2026-12-23T08:00:00.000Z';
let dir: string;
let store: Store;

const card = (id: string, title = id) => store.upsertCard({
  id, fingerprint: id, kind: 'decision', workspace: 'work', priority: 'normal', basePriority: 'normal', score: 50,
  status: 'open', title, summary: title, body: title, recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: null,
  sender: null, channel: null, buriedTurns: 0, askCreatedAt: at, snoozedUntil: null, resolvedAt: null,
  resolutionNote: null, appliedRuleIds: [], metadata: {},
});
const chat = (id: string, text = 'Can you confirm the date?'): CommsItem => ({
  id, workspace: 'work', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply', contact: 'Dana Reyes',
  subject: id, preview: text, fullText: text,
  messages: [{ id: `${id}-1`, isOperator: false, sender: 'Dana Reyes', sentAt: at, text }],
  sourceFile: null, threadId: null, threadLink: null, createdAt: at, updatedAt: at,
});
const thread = (id: string): Workstream => ({
  id, workspace: 'work', title: id, threadId: id, threadLink: `t3-thread://v2/env-laptop/${id}`, status: 'idle', activeProvider: 'claude-slot-a', activeModel: 'claude-opus-5-5',
  activeOptions: null, activeRun: null, lane: 'min', blockedOnMeCount: 0, waitingOnOthersCount: 0, hasActiveRun: false,
  runningWorkersCount: 0, itemCount: 1, compactionRisk: false, openPrs: [], blockedOnMeSummary: [],
  waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: at,
} as Workstream);

const open = (id: string) => store.listCards('open').find((one) => one.id === id);
const stored = (id: string) => store.listComms().find((one) => one.id === id);
const written = () => Number((store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-rows-'));
  store = new Store(path.join(dir, 'inbox.sqlite'));
  card('a');
  card('b');
  store.upsertCommsItem(chat('c'));
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('rows kept between reads', () => {
  it('hands out the same row until it is written, and only that one anew', () => {
    const [a, b] = [open('a'), open('b')];
    expect(open('a')).toBe(a);
    card('a', 'A new title');
    expect(open('a')).toMatchObject({ title: 'A new title' });
    expect(open('b')).toBe(b);
  });

  it('sees a write no function of the store made', () => {
    open('a');
    store.db.prepare("UPDATE cards SET title = 'Written directly' WHERE id = 'a'").run();
    expect(open('a')?.title).toBe('Written directly');
    store.db.prepare("DELETE FROM cards WHERE id = 'a'").run();
    expect(open('a')).toBeUndefined();
  });

  it('forgets what a transaction wrote and took back', () => {
    open('a');
    expect(() => store.runInTransaction(() => {
      card('a', 'Never happened');
      expect(open('a')?.title).toBe('Never happened');
      throw new Error('taken back');
    })).toThrow('taken back');
    expect(open('a')?.title).toBe('a');
  });

  it('sees what another process wrote', () => {
    open('a');
    const other = new DatabaseSync(path.join(dir, 'inbox.sqlite'));
    other.prepare("UPDATE cards SET title = 'From outside' WHERE id = 'a'").run();
    other.close();
    expect(open('a')?.title).toBe('From outside');
  });

  it('cannot be changed by whoever reads it', () => {
    const row = open('a')!;
    expect(() => { row.metadata.note = 'changed'; }).toThrow(TypeError);
    expect(() => { row.title = 'changed'; }).toThrow(TypeError);
  });

  it('reads a chat again when it changed, and keeps it when a pass lists it as it was', () => {
    const before = stored('c');
    store.upsertCommsItem(chat('c'));
    expect(stored('c')).toBe(before);
    store.upsertCommsItem({ ...chat('c', 'Any news?'), updatedAt: '2026-12-23T09:00:00.000Z' });
    expect(stored('c')?.fullText).toBe('Any news?');
  });
});

describe('a pass that finds nothing new', () => {
  it('writes no thread, chat or setting again', () => {
    store.replaceWorkstreams([thread('t1'), thread('t2')]);
    store.setMeta('coverage', 'all');
    const before = written();
    store.replaceWorkstreams([thread('t1'), thread('t2')]);
    store.upsertCommsItem(chat('c'));
    store.setMeta('coverage', 'all');
    expect(written()).toBe(before);
  });

  it('writes the threads again when one of them, or their order, changed', () => {
    store.replaceWorkstreams([thread('t1'), thread('t2')]);
    store.replaceWorkstreams([thread('t2'), thread('t1')]);
    expect(store.listWorkstreams().map((one) => one.id).sort()).toEqual(['t1', 't2']);
    store.replaceWorkstreams([{ ...thread('t2'), title: 'Renamed' }]);
    expect(store.listWorkstreams().map((one) => one.title)).toEqual(['Renamed']);
  });
});
