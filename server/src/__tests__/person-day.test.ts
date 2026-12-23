import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultOnboardingPreferences } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackerTriageContent } from '../collectors/tracker-triage.js';
import { collectLinearTrackers, collectPlaneTrackers } from '../collectors/trackers.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import { readJira } from '../linked-accounts/readers.js';
import { applyQuietHours } from '../onboarding/apply.js';
import { serverTimeZone, timeZoneOffsetMinutes } from '../onboarding/quiet-hours.js';
import { endOfPersonDay, personToday, setPersonTimeZone } from '../person-time.js';
import type { RuntimeConfig, TrackerItem } from '../types.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-day-'));
  fs.writeFileSync(path.join(dir, 'linear.env'), 'LINEAR_API_KEY=lin_test\n');
  fs.writeFileSync(path.join(dir, 'plane.env'), 'PLANE_API_KEY=plane_test\n');
});
afterEach(() => {
  setPersonTimeZone(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
};
/** What finishing setup saves for a person whose browser names this zone. */
const livesIn = (timezone: string | null) => {
  const preferences = defaultOnboardingPreferences();
  return { ...preferences, quietHours: { ...preferences.quietHours, timezone } };
};

// 21:00 in Berlin, 15:00 in New York, 09:00 the next day in Auckland, 01:00 the next day in Karachi.
const EVENING_IN_BERLIN = '2026-12-23T20:00:00.000Z';

describe('the day where the person is', () => {
  it('follows the zone saved with the quiet hours, and the server\'s own zone until one is saved', () => {
    const config = { quietHoursPkt: { start: 0, end: 0 } } as RuntimeConfig;
    const now = new Date(EVENING_IN_BERLIN);
    applyQuietHours(config, livesIn('Europe/Berlin'));
    expect(personToday(now)).toBe('2026-12-23');
    applyQuietHours(config, livesIn('Pacific/Auckland'));
    expect(personToday(now)).toBe('2026-12-24');

    const serverDay = new Date(now.getTime() + timeZoneOffsetMinutes(serverTimeZone()!, now) * 60_000).toISOString().slice(0, 10);
    applyQuietHours(config, livesIn(null));
    expect(personToday(now)).toBe(serverDay);
    applyQuietHours(config, livesIn('Pacific/Auckland'));
    applyQuietHours(config, null);
    expect(personToday(now)).toBe(serverDay);
    setPersonTimeZone('Not/AZone');
    expect(personToday(now)).toBe(serverDay);
  });

  it('ends a day at 23:59 there, also on the days the clock changes', () => {
    setPersonTimeZone('America/New_York');
    expect(endOfPersonDay('2026-12-23')).toBe('2026-12-24T04:59:00.000Z');
    expect(endOfPersonDay('2026-03-08')).toBe('2026-03-09T03:59:00.000Z');
    expect(endOfPersonDay('2026-11-01')).toBe('2026-11-02T04:59:00.000Z');
    setPersonTimeZone('Pacific/Auckland');
    expect(endOfPersonDay('2026-12-24')).toBe('2026-12-24T10:59:00.000Z');
    expect(endOfPersonDay('2026-04-05')).toBe('2026-04-05T11:59:00.000Z');
    expect(endOfPersonDay('2026-09-27')).toBe('2026-09-27T10:59:00.000Z');
  });

  it('gives no moment for text that is no date', () => {
    for (const day of [null, undefined, '', 'soon', '2026-02-30', '2026-13-01']) expect(endOfPersonDay(day)).toBeNull();
  });

  it('is known again after a restart', async () => {
    vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'missing.json'));
    const options = {
      dbPath: path.join(dir, 'data', 'inbox.sqlite'),
      uploadsDir: path.join(dir, 'uploads'),
      disableTimer: true,
      connectors: { env: {} },
      configOverride: { t3DataDir: path.join(dir, 't3'), t3HistoryBin: path.join(dir, 'missing'), t3CliBin: path.join(dir, 'missing') },
    };
    fs.mkdirSync(path.join(dir, 'data'));
    const now = new Date(EVENING_IN_BERLIN);
    const first = await createApp(options);
    try {
      const { version } = (await first.app.inject('/api/onboarding')).json() as { version: number };
      const saved = await first.app.inject({
        method: 'POST', url: '/api/onboarding/complete', payload: { version, preferences: { quietHours: livesIn('Pacific/Auckland').quietHours } },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(personToday(now)).toBe('2026-12-24');
    } finally {
      await first.app.close();
    }
    setPersonTimeZone('Europe/Berlin');
    const second = await createApp(options);
    try {
      expect(personToday(now)).toBe('2026-12-24');
    } finally {
      await second.app.close();
    }
  });
});

describe('due today and overdue', () => {
  function runtime(): RuntimeConfig {
    vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'missing.json'));
    return {
      ...loadConfig(dir),
      linearEnvFile: path.join(dir, 'linear.env'),
      planeEnvFile: path.join(dir, 'plane.env'),
      planeBaseUrl: 'https://plane.example.test',
      planeWorkspaceSlug: 'demo',
      operatorEmail: 'operator@example.com',
      operatorNames: ['Operator'],
    };
  }

  /** Both trackers list one item due on `due`. */
  function trackersWith(due: string) {
    const page = (results: unknown[]) => ({ results, next_page_results: false, next_cursor: null });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('linear')) {
        return Response.json({ data: {
          viewer: { id: 'v1', name: 'Operator' },
          myIssues: { nodes: [{
            id: 'a-1', identifier: 'WEB-1', title: 'Send the invoice', dueDate: due, priority: 2, url: null,
            updatedAt: '2026-12-01T00:00:00.000Z', state: { name: 'Todo', type: 'unstarted' },
            assignee: { id: 'v1', name: 'Operator' }, team: { id: 't1', key: 'WEB', name: 'Web' }, project: null,
          }], pageInfo: { hasNextPage: false, endCursor: null } },
          teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
        } });
      }
      if (url.includes('/members')) return Response.json([{ id: 'm1', display_name: 'Operator', email: 'operator@example.com' }]);
      if (url.includes('/users/me')) return Response.json({ id: 'm1', display_name: 'Operator', email: 'operator@example.com' });
      if (url.includes('/states')) return Response.json(page([{ id: 's1', name: 'Todo', group: 'unstarted' }]));
      if (/\/(work-)?items|\/issues/.test(url)) {
        return Response.json(page([{
          id: 'w1', sequence_id: 7, name: 'Renew the certificate', state: 's1', priority: 'high', assignees: ['m1'],
          target_date: due, updated_at: '2026-12-01T00:00:00.000Z',
        }]));
      }
      if (url.includes('/projects')) return Response.json(page([{ id: 'p1', name: 'Operations', identifier: 'OPS' }]));
      return Response.json(page([]));
    }));
  }
  const marks = async (config: RuntimeConfig) => {
    const [linear, plane] = [await collectLinearTrackers(config), await collectPlaneTrackers(config)];
    expect([linear.error, plane.error]).toEqual([null, null]);
    return [...linear.items, ...plane.items].map((item) => [item.issueKey, item.isDueToday, item.isOverdue]);
  };

  it('an item due today is due today until the day ends where the person is', async () => {
    const config = runtime();
    trackersWith('2026-12-23');
    applyQuietHours(config, livesIn('Europe/Berlin'));
    at(EVENING_IN_BERLIN);
    expect(await marks(config)).toEqual([['WEB-1', true, false], ['OPS-7', true, false]]);
    at('2026-12-23T23:01:00.000Z');
    expect(await marks(config)).toEqual([['WEB-1', false, true], ['OPS-7', false, true]]);
  });

  it('an item is due from the start of its day where the person is', async () => {
    const config = runtime();
    trackersWith('2026-12-24');
    applyQuietHours(config, livesIn('Pacific/Auckland'));
    at('2026-12-23T18:00:00.000Z');
    expect(await marks(config)).toEqual([['WEB-1', true, false], ['OPS-7', true, false]]);
    // Someone moves to New York and saves their quiet hours there. The next read follows them.
    applyQuietHours(config, livesIn('America/New_York'));
    expect(await marks(config)).toEqual([['WEB-1', false, false], ['OPS-7', false, false]]);
  });

  it('a Jira issue is overdue only after its day ends where the person is', async () => {
    const read = () => readJira(
      { connectorId: 'jira', via: 'api_key', token: 'made-up', account: null, settings: { site: 'team.atlassian.net', email: 'me@example.test' } },
      {
        http: async () => ({ status: 200, body: { issues: [{ key: 'OPS-1', fields: { summary: 'Renew the certificate', duedate: '2026-12-23' } }] } }),
        ghApi: async () => null,
      }
    );
    setPersonTimeZone('Europe/Berlin');
    at(EVENING_IN_BERLIN);
    expect((await read()).items[0]).toMatchObject({ reason: 'Due', urgent: false, dueAt: '2026-12-23T22:59:00.000Z' });
    at('2026-12-23T23:01:00.000Z');
    expect((await read()).items[0]).toMatchObject({ reason: 'Overdue' });
  });

  it('the card of due items ends with the day where the person is', () => {
    setPersonTimeZone('America/New_York');
    const item = { issueKey: 'WEB-1', title: 'Send the invoice', stateName: 'Todo', dueDate: '2026-12-23', isOverdue: false, isDueToday: true, priority: 'high', source: 'linear' } as TrackerItem;
    const card = trackerTriageContent([item]);
    expect(card.dueAt).toBe('2026-12-24T04:59:00.000Z');
    expect(card.items[0].deadlineAt).toBe('2026-12-24T04:59:00.000Z');
    expect(trackerTriageContent([{ ...item, dueDate: null }]).dueAt).toBeNull();
  });
});
