import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { AutomationService } from '../services/automation.js';
import type { RuntimeConfig } from '../types.js';

/** What an open Settings page is told about tidying: the time of its last change, in each state it gets. */
const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function service() {
  const t3DataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tidying-open-page-'));
  dirs.push(t3DataDir);
  const store = new Store(':memory:');
  const config = { t3DataDir, workspaces: [] } as unknown as RuntimeConfig;
  const told: { at: string | null; running: string[] }[] = [];
  const tidying: AutomationService = new AutomationService(store, config, () => {
    const { tasks } = tidying.settings;
    told.push({ at: tidying.updatedAt, running: tasks.filter((task) => task.lastStatus === 'running').map((task) => task.id) });
  });
  return { store, config, tidying, told };
}

describe('An open Settings page and tidying', () => {
  it('is told when a run begins and when it ended, each with a later time', async () => {
    const { tidying, told } = service();
    const before = tidying.updatedAt!;
    await tidying.run('reconcile_cards', true);
    expect(told.map(({ running }) => running)).toEqual([['reconcile_cards'], []]);
    expect(before < told[0].at! && told[0].at! < told[1].at!).toBe(true);
    // The settings it then reads are the ones of that time, so it does not ask again.
    expect(tidying.settings.updatedAt).toBe(told[1].at);
    expect(tidying.settings.tasks.find((task) => task.id === 'reconcile_cards')?.lastStatus).toBe('ok');
  });

  it('gets a later time with every change, also with a clock that was set back and after a restart', () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00.000Z') });
    const { store, config, tidying } = service();
    const times = [tidying.updatedAt!];
    const change = (enabled: boolean) => times.push(tidying.update({ enabled }).updatedAt!);
    change(false);
    change(true);
    vi.setSystemTime(new Date('2026-01-01T11:00:00.000Z'));
    change(false);
    times.push(new AutomationService(store, config, () => {}).updatedAt!);
    expect(new Set(times).size).toBe(times.length);
    expect(times).toEqual([...times].sort());
  });
});
