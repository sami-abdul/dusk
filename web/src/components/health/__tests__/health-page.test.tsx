import { useState, type FC } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BRAND,
  type ConnectorSetupResponse, type DashboardSnapshot, type HealthCheck, type MachineHealth, type T3Health, type T3Plans, type WhatsAppStatusResponse,
} from '@dusk/shared';
import { HealthPage, HealthView } from '@/components/HealthView';
import { byAttr, call, click, findAll, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { coverageWords } from '@/components/T3CoverageBanner';
import { FluidProvider } from '@/lib/fluid-provider';
import { HealthStrip } from '../HealthStrip';
import { FIRST_ANSWERS_MS, READING_MS, useHealthReads, type HealthReads, type HealthReadsApi } from '../useHealthReads';

const NOW = new Date(2026, 11, 23, 14, 30).getTime();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const check = (patch: Partial<HealthCheck>): HealthCheck => ({
  id: 'connector:x', category: 'connector', name: 'X', state: 'ok', summary: 'Fine', detail: null, repairHint: null,
  lastCheckedAt: at(1), lastSuccessAt: null, ...patch,
});
const machine = (name: string, patch: Partial<MachineHealth> = {}): MachineHealth => ({
  id: name.toLowerCase(), name, kind: 'desktop', thisDevice: false, state: 'connected', route: 'local', reason: null, silent: false, lastSuccessAt: null, ...patch,
});
const STUDIO = machine('Studio', { thisDevice: true });
const t3 = (machines: MachineHealth[], patch: Partial<T3Health> = {}): T3Health => ({ state: 'connected', otherProfile: false, machines, ...patch });
const snapshot = (patch: Partial<DashboardSnapshot> = {}) =>
  ({ syncedAt: at(0), health: [], subscriptions: [], t3: t3([STUDIO]), ...patch }) as unknown as DashboardSnapshot;

const tools = (...services: object[]) => ({ services }) as unknown as ConnectorSetupResponse;
const GITHUB = {
  id: 'github', name: 'GitHub', blurb: 'Issues assigned to you', status: 'connected', methods: [], usedBy: [],
  intake: { state: 'read', line: '7 issues assigned to you' },
};
const NO_PLANS: T3Plans = { plans: [], live: true };
const reads = (patch: Partial<HealthReads> = {}): HealthReads => ({
  tools: tools(GITHUB), whatsapp: null, plans: NO_PLANS, toolsFailed: false, ready: true, refresh: async () => {}, ...patch,
});
const page = (patch: Partial<DashboardSnapshot> = {}, extra: { lostSince?: number; reads?: HealthReads } = {}) =>
  renderToStaticMarkup(
    <FluidProvider>
      <HealthPage snapshot={snapshot(patch)} lostSince={extra.lostSince ?? null} reads={extra.reads ?? reads()} nowMs={NOW} onCheckNow={() => {}} onOpenSettings={() => {}} />
    </FluidProvider>
  );
/** The tone of every badge on the page. */
const tones = (html: string) => [...html.matchAll(/data-tone="(\w+)"/g)].map((found) => found[1]);

describe('the Health page', () => {
  it('says that everything works, and names the machine and the tool it says it for', () => {
    const html = page();
    expect(html).toContain('data-health-headline="ok"');
    expect(html).toContain('Everything works');
    expect(html.replace(/<[^>]+>/g, '')).toContain(`Studio ${BRAND.name} runs here`);
    expect(html).toContain('7 issues assigned to you');
    expect(html).toContain('Checked just now');
  });

  it('is not green when no T3 is connected', () => {
    const html = page({ t3: t3([], { state: 'missing' }) });
    expect(html).toContain('T3 is not connected');
    expect(html).toContain('data-health-fix="connections"');
    expect(html).not.toContain('Everything works');
    expect(html).not.toContain('data-health-section="machines"');
  });

  it('names no time before the server checked anything', () => {
    const html = page({ syncedAt: new Date(0).toISOString() });
    expect(html).toContain('Checking for the first time');
    expect(html).toContain('Not checked yet');
    expect(html).not.toMatch(/\d+ days ago|Everything works/);
  });

  it('shows nothing as good while it does not hear the server, and leaves the reason to the line on top', () => {
    const html = page({}, { lostSince: new Date(2026, 11, 23, 14, 5).getTime() });
    expect(html).toContain('This is how it was at 14:05');
    expect(html).not.toMatch(/Everything works|does not answer|not running/);
    expect(tones(html)).not.toContain('ok');
    expect(html).toMatch(/<button[^>]*(?:disabled=""[^>]*data-health-sync|data-health-sync[^>]*disabled="")/);
  });

  it('lists each fault once, with one button where there is something to press', () => {
    const html = page({
      health: [check({ id: 'connector:linear', name: 'Linear', state: 'broken', summary: 'Linear HTTP 401' }), check({ id: 'connector:plane', name: 'Plane', state: 'degraded' })],
    });
    expect(html).toContain('2 things need a look');
    expect(html.match(/data-health-entry=/g)).toHaveLength(2);
    expect(html.match(/data-health-fix=/g)).toHaveLength(1);
    expect(html).not.toContain('HTTP 401');
    expect(html).not.toContain('data-health-headline');
  });

  it('says from when the plans are when T3 did not send them just now', () => {
    const plan = {
      providerInstanceId: 'claudeAgent', displayName: 'Claude', shortBadge: 'Cl', accentColor: null, driver: 'claudeAgent',
      quota: { headroomPct: 62, fiveHourUsedPct: 38, sevenDayUsedPct: 10, exhausted: false, healthy: true, source: 't3', note: null, resetsAt: null },
    } as unknown as T3Plans['plans'][number];
    const now = page({}, { reads: reads({ plans: { plans: [plan], live: true } }) });
    expect(now).toContain('62% left');
    expect(now).not.toContain('it may be out of date');
    expect(page({}, { reads: reads({ plans: { plans: [plan], live: false } }) })).toContain('T3 did not send this just now, so it may be out of date.');
  });

  it('says so when no tool is connected, and when the tools could not be read', () => {
    expect(page({}, { reads: reads({ tools: tools() }) })).toContain('No tool is connected.');
    const failed = page({}, { reads: reads({ tools: null, toolsFailed: true }) });
    expect(failed).toContain('Your tools could not be read just now.');
    expect(failed).not.toContain('No tool is connected.');
    // Until the first answers are in there is no part to push down.
    expect(page({}, { reads: reads({ tools: null, ready: false }) })).not.toContain('data-health-section="tools"');
  });

  it('keeps the texts of the kit in a closed part, and the computer in one line', () => {
    const html = page({
      health: [
        check({ id: 'host:local-resources', category: 'host', name: 'Studio', summary: '14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.' }),
        check({ id: 'updater:notes', category: 'watch', name: 'Notes updater', summary: 'Ran at 14:00' }),
      ],
    });
    expect(html).toContain('More checks on this computer (1)');
    expect(html).not.toContain('Notes updater');
    expect(html).toContain(`${BRAND.name} runs on Studio. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.`);
  });
});

describe('the strip over the other pages', () => {
  const strip = (patch: Partial<DashboardSnapshot>, hidden = false) =>
    renderToStaticMarkup(<FluidProvider><HealthStrip snapshot={snapshot(patch)} hidden={hidden} onOpen={() => {}} /></FluidProvider>);
  const refused = check({ id: 'connector:linear', name: 'Linear', state: 'broken', summary: 'Linear HTTP 401' });

  it('names the first fault in the words of the page and counts the others', () => {
    expect(strip({ health: [refused] })).toMatch(/>Linear does not accept the key</);
    const two = strip({ health: [refused], t3: t3([STUDIO, machine('Laptop', { state: 'refused' })]) });
    expect(two).toMatch(/>Connect Laptop again, and 1 more</);
    expect(two).toContain('Open Health');
  });

  it('is not there on Health, with nothing wrong, or for a tool that only did not answer just now', () => {
    expect(strip({ health: [refused] }, true)).toBe('');
    expect(strip({})).toBe('');
    expect(strip({ health: [check({ id: 'connector:linear', name: 'Linear', state: 'degraded' })] })).toBe('');
  });
});

describe('what was left out of the history of T3', () => {
  const coverage = (patch: object) => ({ incomplete: true, threadsScanned: 400, threadsOmitted: 0, messageWindowsTruncated: 0, ...patch }) as never;

  it('says how much and where to find the rest', () => {
    expect(coverageWords(coverage({ threadsOmitted: 1 }))).toEqual({
      title: 'Some older threads are left out', line: `${BRAND.name} read your 400 newest threads. 1 older one is left out. Look for the rest in T3.`,
    });
    expect(coverageWords(coverage({ messageWindowsTruncated: 3 }))).toEqual({
      title: 'Some threads were read only in part', line: 'In 3 long threads it read only the newest messages. Look for the rest in T3.',
    });
    expect(coverageWords(coverage({ draftsUnread: 1 }))).toEqual({
      title: 'Some drafts may be missing', line: 'In 1 very long message it could not read every draft. Look for the rest in T3.',
    });
    expect(coverageWords(coverage({ messageWindowsTruncated: 1, draftsUnread: 2 }))).toEqual({
      title: 'Some threads were read only in part',
      line: 'In 1 long thread it read only the newest messages. In 2 very long messages it could not read every draft. Look for the rest in T3.',
    });
    expect(coverageWords(coverage({ threadsUnread: 1, messageWindowsTruncated: 1 }))).toEqual({
      title: 'Some threads were read only in part',
      line: '1 thread holds something that cannot be read, so new questions there may be missing. In 1 long thread it read only the newest messages. Look for the rest in T3.',
    });
    expect(coverageWords(coverage({ incomplete: false }))).toBeNull();
    expect(coverageWords(undefined)).toBeNull();
  });
});

describe('what the page reads on its own', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stubWindow();
  });
  afterEach(async () => {
    await unmountAll();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** An API whose answers come when the test says so. */
  function heldApi() {
    const waiting: Record<keyof HealthReadsApi, { answer: (value: unknown) => void; fail: () => void; fresh: boolean }[]> = { tools: [], whatsapp: [], plans: [] };
    const ask = (key: keyof HealthReadsApi) => (fresh = false) =>
      new Promise<never>((answer, reject) => void waiting[key].push({ answer: answer as (value: unknown) => void, fail: () => reject(new Error('HTTP 502')), fresh }));
    return { waiting, api: { tools: ask('tools'), whatsapp: ask('whatsapp'), plans: ask('plans') } as unknown as HealthReadsApi };
  }
  async function open(api: HealthReadsApi) {
    let latest!: HealthReads;
    let set!: (props: { at: string; lost: boolean }) => void;
    await mount(() => {
      const [props, setProps] = useState({ at: 'one', lost: false });
      set = setProps;
      latest = useHealthReads({ ...props, api });
      return null;
    });
    return { now: () => latest, set: (props: { at: string; lost: boolean }) => call(set, props) };
  }
  const quick = (patch: Partial<HealthReadsApi> = {}): HealthReadsApi => ({
    tools: async () => tools(GITHUB), whatsapp: async () => ({ connected: false }) as WhatsAppStatusResponse, plans: async () => NO_PLANS, ...patch,
  });

  it('waits for all first answers, and for a second and a half at most', async () => {
    const { api, waiting } = heldApi();
    const { now } = await open(api);
    await call(waiting.tools[0].answer, tools(GITHUB));
    expect(now().ready).toBe(false);
    await call(() => vi.advanceTimersByTimeAsync(FIRST_ANSWERS_MS));
    expect(now()).toMatchObject({ ready: true, plans: null });

    const all = await open(quick());
    expect(all.now().ready).toBe(true);
  });

  it('drops an answer that comes after a newer one', async () => {
    const { api, waiting } = heldApi();
    const { now } = await open(api);
    await call(() => void now().refresh(true));
    expect(waiting.plans.map((asked) => asked.fresh)).toEqual([false, true]);
    await call(waiting.plans[1].answer, { plans: [], live: true });
    await call(waiting.plans[0].answer, { plans: [], live: false });
    expect(now().plans?.live).toBe(true);
  });

  it('keeps the plans that T3 was asked for, when the check brings a new state meanwhile', async () => {
    const { api, waiting } = heldApi();
    const { now, set } = await open(api);
    await call(() => void now().refresh(true));
    await set({ at: 'two', lost: false });
    expect([waiting.plans.length, waiting.tools.length]).toEqual([2, 3]);
    await call(waiting.plans[1].answer, { plans: [], live: true });
    expect(now().plans?.live).toBe(true);
    await set({ at: 'three', lost: false });
    expect(waiting.plans.map((asked) => asked.fresh)).toEqual([false, true, false]);
  });

  it('keeps what it read when a later read fails, and says so only when there is nothing', async () => {
    let works = false;
    const { now } = await open(quick({
      tools: async () => {
        if (!works) throw new Error('HTTP 502');
        return tools(GITHUB);
      },
    }));
    expect(now().toolsFailed).toBe(true);
    works = true;
    await call(() => now().refresh());
    expect(now()).toMatchObject({ toolsFailed: false, tools: { services: [{ id: 'github' }] } });
    works = false;
    await call(() => now().refresh());
    expect(now()).toMatchObject({ toolsFailed: false, tools: { services: [{ id: 'github' }] } });
  });

  it('asks again after every check of the server, and nothing while the server is gone', async () => {
    const ask = vi.fn(async () => NO_PLANS);
    const { set } = await open(quick({ plans: ask }));
    await set({ at: 'two', lost: false });
    expect(ask).toHaveBeenCalledTimes(2);
    await set({ at: 'three', lost: true });
    expect(ask).toHaveBeenCalledTimes(2);
    await set({ at: 'three', lost: false });
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('opens the tools at the row of the one that needs the person', async () => {
    const openSettings = vi.fn();
    const { view } = await mount(() => HealthPage({
      snapshot: snapshot({ health: [check({ id: 'connector:linear', name: 'Linear', state: 'broken', summary: 'Linear HTTP 401' })], t3: t3([], { state: 'missing' }) }),
      lostSince: null, reads: reads(), nowMs: NOW, onCheckNow: () => {}, onOpenSettings: openSettings,
    }));
    for (const { type, props } of findAll(view(), (el) => el.props.entry !== undefined)) {
      await click(byAttr((type as FC)(props), 'data-health-fix'));
    }
    expect(openSettings.mock.calls).toEqual([['connections', undefined], ['connectors', 'linear']]);
  });

  it('reads the plans again when T3 on this computer comes back, also while another machine stayed connected', async () => {
    const plansAsked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).includes('/api/plans')) plansAsked.push(String(url));
      return new Response(JSON.stringify({ services: [], plans: [], live: true }), { headers: { 'content-type': 'application/json' } });
    });
    let set!: (state: MachineHealth['state']) => void;
    await mount(() => {
      const [state, setState] = useState<MachineHealth['state']>('asleep');
      set = setState;
      const machines = [{ ...STUDIO, state }, machine('Laptop')];
      return HealthView({ snapshot: snapshot({ t3: t3(machines) }), lost: false, onCheckNow: () => {}, onOpenSettings: () => {} });
    });
    expect(plansAsked).toHaveLength(1);
    await call(set, 'connected');
    expect(plansAsked).toHaveLength(2);
  });

  it('asks again every moment only while a tool is read for the first time', async () => {
    let state = 'reading';
    const ask = vi.fn(async () => tools({ ...GITHUB, intake: { state, line: '' } }));
    await open(quick({ tools: ask }));
    expect(ask).toHaveBeenCalledTimes(1);
    await call(() => vi.advanceTimersByTimeAsync(READING_MS));
    expect(ask).toHaveBeenCalledTimes(2);
    state = 'read';
    await call(() => vi.advanceTimersByTimeAsync(READING_MS));
    expect(ask).toHaveBeenCalledTimes(3);
    await call(() => vi.advanceTimersByTimeAsync(READING_MS * 5));
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
