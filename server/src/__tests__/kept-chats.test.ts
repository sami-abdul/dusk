import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectVaultComms } from '../collectors/comms.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import type { CommsItem, RuntimeConfig } from '../types.js';

/*
 * The chats in the notes folder are read and stored again only when a file, a setting or the time
 * changes what they show. Each test compares a server that has read before with one that never did.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let dir: string;
let warm: RuntimeConfig;
/** What the files below are dated by: a moment that lies days before the week's end of each. */
let start: number;

const server = (patch: Partial<RuntimeConfig> = {}) => ({
  vaultDir: dir, operatorNames: ['Operator'], operatorEmail: 'ops@studio.example',
  workspaces: ['studio', 'northwind'].map((id) => ({
    id, label: id, description: '', threadTitlePatterns: [], commsFilePatterns: [id], trackerSources: [],
  })),
  ...patch,
}) as unknown as RuntimeConfig;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
function write(name: string, text: string, at = start) {
  fs.writeFileSync(path.join(dir, 'meetings', name), text);
  fs.utimesSync(path.join(dir, 'meetings', name), at / 1000, at / 1000);
}
const chat = (text: string) => `---\ntitle: "Dana Reyes on WhatsApp"\n---\n\`\`\`text\n[${day(start)} 09:00] Dana Reyes: ${text}\n\`\`\`\n`;
const email = (received: string) => `---\nsource: zoho-mail\naccount: ops@studio.example\ntitle: Team Inbox, backfilled\n---
- Sender: Lee Park <lee@northwind.example>\n- Subject: Invoice 7\n- Received: ${received}\n\nCan you send invoice 7 again?\n`;
/** How many files a read opened. */
function filesReadBy(work: () => unknown): number {
  const opened = [vi.spyOn(fs, 'readFileSync'), vi.spyOn(fs, 'openSync')];
  work();
  const count = opened.reduce((sum, { mock }) => sum + mock.calls.length, 0);
  for (const spy of opened) spy.mockRestore();
  return count;
}
/** The chats as a server that read before gives them, after checking that a new one finds the same. */
function chats(): CommsItem[] {
  const { items } = collectVaultComms(warm);
  expect(items).toEqual(collectVaultComms(server({ operatorNames: [...warm.operatorNames], workspaces: warm.workspaces })).items);
  return items;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-chats-'));
  fs.mkdirSync(path.join(dir, 'meetings'));
  start = Date.now();
  // Ten seconds on, so the files count as written.
  vi.useFakeTimers({ toFake: ['Date'], now: start + 10_000 });
  write(`${day(start)}-studio-dana-reyes-whatsapp.md`, chat('Can you send the plan today?'));
  write(`${day(start)}-northwind-inbox-0900.md`, email(new Date(start - HOUR).toISOString()));
  warm = server();
  expect(chats()).toHaveLength(2);
});
afterEach(() => {
  setPersonTimeZone(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('chats of files that did not change', () => {
  it('are the same objects, and no file is read for them', () => {
    const before = chats();
    let after: CommsItem[] = [];
    expect(filesReadBy(() => { after = collectVaultComms(warm).items; })).toBe(0);
    expect(after).toBe(before);
  });

  it('show a file that was written again, one that is new and one that is gone', () => {
    const name = `${day(start)}-studio-dana-reyes-whatsapp.md`;
    write(name, chat('Can you send the plan now?'));
    expect(chats().find(({ sourceFile }) => sourceFile === name)!.preview).toContain('the plan now?');
    write(`${day(start)}-studio-lee-park-whatsapp.md`, chat('Shall we meet?'));
    expect(chats()).toHaveLength(3);
    fs.rmSync(path.join(dir, 'meetings', name));
    expect(chats()).toHaveLength(2);
  });

  // The times of a file do not tell two writes of one moment apart.
  it('are read again as long as a file was written this moment', () => {
    vi.setSystemTime(start);
    write(`${day(start)}-studio-dana-reyes-whatsapp.md`, chat('Any news?'));
    for (let i = 0; i < 2; i++) expect(filesReadBy(chats)).toBeGreaterThan(0);
    vi.setSystemTime(start + 10_000);
    expect(filesReadBy(() => collectVaultComms(warm))).toBeGreaterThan(0);
    expect(filesReadBy(() => collectVaultComms(warm))).toBe(0);
  });

  it('are read again after a file could not be read', () => {
    write(`${day(start)}-studio-dana-reyes-whatsapp.md`, chat('Any news?'));
    const read = fs.readFileSync;
    const broken = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, ...rest: []) => {
      if (String(file).includes('dana-reyes')) throw new Error('EIO');
      return read(file, ...rest);
    }) as typeof fs.readFileSync);
    expect(collectVaultComms(warm).items).toHaveLength(1);
    broken.mockRestore();
    expect(chats()).toHaveLength(2);
  });

  it('follow a setting they rest on', () => {
    expect(chats().every(({ state }) => state === 'needs_reply')).toBe(true);
    warm.operatorNames.push('Dana Reyes');
    expect(chats().filter(({ state }) => state === 'needs_reply')).toHaveLength(1);
    const at = () => chats().map(({ channel, workspace }) => `${channel} ${workspace}`).sort();
    expect(at()).toEqual(['Email studio', 'WhatsApp studio']);
    warm.workspaces = warm.workspaces.map((entry) => ({ ...entry, commsFilePatterns: [entry.id === 'studio' ? 'inbox' : 'dana'] }));
    expect(at()).toEqual(['Email studio', 'WhatsApp northwind']);
  });

  it('follow the clock of the person when a message names no zone', () => {
    const writtenAt = (zone: string) => {
      setPersonTimeZone(zone);
      return chats().find(({ channel }) => channel === 'WhatsApp')!.messages![0].sentAt;
    };
    expect(['Asia/Tokyo', 'UTC'].map(writtenAt)).toEqual([`${day(start)}T00:00:00.000Z`, `${day(start)}T09:00:00.000Z`]);
  });
});

describe('chats of files that did not change, as time goes by', () => {
  const later = (ms: number) => vi.setSystemTime(start + ms);

  it('leave when their file is a week old', () => {
    later(7 * DAY - 1000);
    expect(chats()).toHaveLength(2);
    later(7 * DAY + 1000);
    expect(chats()).toEqual([]);
  });

  it('show today in place of a date that is missing', () => {
    write('studio-dana-reyes-whatsapp.md', chat('Undated?').replace(`[${day(start)} 09:00] `, ''));
    const midnight = Date.parse(day(start)) + 2 * DAY;
    const subject = () => chats().find(({ sourceFile }) => sourceFile === 'studio-dana-reyes-whatsapp.md')?.subject;
    vi.setSystemTime(midnight - 1000);
    expect(subject()).toContain(day(midnight - 1000));
    vi.setSystemTime(midnight + 1000);
    expect(subject()).toContain(day(midnight));
  });

  it('take an email in a file of old ones as old once it is', () => {
    const name = `${day(start)}-northwind-inbox-0900.md`;
    write(name, email(new Date(start - 6 * DAY).toISOString()));
    const state = () => chats().find(({ sourceFile }) => sourceFile === name)!.state;
    const before = state();
    later(DAY + 1000);
    expect([before, state()]).toEqual(['needs_reply', 'waiting']);
  });
});

describe('a chat that is stored again', () => {
  let store: Store;
  let item: CommsItem;
  const stored = () => store.getCommsById(item.id)!;
  const written = (work: () => void) => {
    const run = vi.spyOn(StatementSync.prototype, 'run');
    work();
    const count = run.mock.calls.length;
    run.mockRestore();
    return count;
  };

  beforeEach(() => {
    store = new Store(path.join(dir, 'inbox.sqlite'));
    item = chats().find(({ channel }) => channel === 'WhatsApp')!;
    store.upsertCommsItem(item);
  });
  afterEach(() => store.close());

  it('writes nothing while its row is what it left behind', () => {
    const before = stored();
    expect(written(() => store.upsertCommsItem(item))).toBe(0);
    expect(stored()).toEqual(before);
    expect(written(() => store.upsertCommsItem({ ...item }))).toBeGreaterThan(0);
    expect(stored()).toEqual(before);
  });

  it('stays closed when a person or the check of open asks closed it, until there is news', () => {
    store.updateCommsState(item.id, 'archived');
    for (let i = 0; i < 2; i++) store.upsertCommsItem(item);
    expect(stored().state).toBe('archived');
    const news = { ...item, fullText: 'Dana Reyes: And the budget?', messages: [...item.messages!, { ...item.messages![0], id: 'next', text: 'And the budget?' }] };
    for (let i = 0; i < 2; i++) store.upsertCommsItem(news);
    expect(stored().state).toBe('needs_reply');
    expect(store.resolveCommsEvent(news, 'resolved_by_reconciler')).toBe(true);
    for (let i = 0; i < 2; i++) store.upsertCommsItem(news);
    expect(stored()).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });
  });

  it('comes back after its row was removed or changed, also by another program', () => {
    store.db.prepare('DELETE FROM comms_items WHERE id = ?').run(item.id);
    store.upsertCommsItem(item);
    expect(stored().contact).toBe(item.contact);
    const other = new DatabaseSync(path.join(dir, 'inbox.sqlite'));
    other.prepare("UPDATE comms_items SET contact = 'Someone else' WHERE id = ?").run(item.id);
    other.close();
    store.upsertCommsItem(item);
    expect(stored().contact).toBe(item.contact);
  });
});
