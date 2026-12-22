import { act, Children, isValidElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationSettingsView,
  resetAutomationSettingsCoordinatorForTest,
  SETTINGS_SLOW_READ_MS,
} from '@/components/AutomationSettingsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import { FluidProvider } from '@/lib/fluid-provider';
import { pr11Api } from '@/lib/pr11-api';
import type { AutomationSettingsState, ProviderCatalogEntry } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';

const snapshot: DashboardSnapshot = {
  syncedAt: '2026-01-01T00:00:00Z', hostName: '', tailscaleUrl: '',
  counts: {
    needsYou: 0, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0,
    dueTrackerMe: 0, waitingOnOthers: 0,
  },
  cards: [], workspaces: [], workstreams: [], projects: [], comms: [], health: [],
  subscriptions: [], trackers: [], rules: [], recentAudit: [],
  pushStatus: {
    enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 },
  },
  voiceStatus: { available: false, model: '' },
};
const providerCatalog: ProviderCatalogEntry[] = [{
  providerId: 'slot', provider: 'other', label: 'Slot', status: 'ok', accentColor: '#aaaaaa', models: [],
}];
const initial: AutomationSettingsState = {
  enabled: true, intervalMinutes: 30, provider: '', model: '', effort: null, updatedAt: null, providerNote: null, suggestedPlan: null, profile: 'local',
  tasks: ['reconcile_cards', 'reconcile_comms', 'triage_degraded_health'].map((id) => ({
    id, label: id, enabled: true, description: 'Maintenance task', lastStatus: 'idle',
    lastRunAt: null, lastSummary: null, lastError: null, lastDurationMs: null,
  })),
  recentRuns: [],
};
const paused = { ...initial, enabled: false };
const saved = (settings: AutomationSettingsState) => ({ ok: true, settings });
const run = {
  id: 'run-1', taskId: 'reconcile_cards', taskLabel: 'Reconcile cards', status: 'ok',
  startedAt: snapshot.syncedAt, finishedAt: snapshot.syncedAt, durationMs: 0,
  provider: null, model: null, effort: null, summary: 'Done', error: null, trigger: 'manual',
} as const;
const ran = {
  ...saved({ ...initial, recentRuns: [run] }), runs: [run], run, summary: 'Done', snapshot,
};

const http = vi.fn<typeof fetch>();
const onSnapshot = vi.fn();
let root: Root | undefined;
let view: ReactNode;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  vi.spyOn(toast, 'success').mockReturnValue('success');
  vi.spyOn(toast, 'error').mockReturnValue('error');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  resetAutomationSettingsCoordinatorForTest();
  http.mockReset();
  onSnapshot.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The suite runs under Node. React owns state, effects, and cleanup on a root with no host
// children. Keep the returned elements to invoke their controls and render the real markup.
async function mount(response: Response | Error = Response.json({ settings: initial })) {
  if (response instanceof Error) http.mockRejectedValueOnce(response);
  else http.mockResolvedValueOnce(response);
  function Capture() {
    view = AutomationSettingsView({ snapshot, providerCatalog, onSnapshot });
    return null;
  }
  root = createRoot({
    nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
  } as unknown as HTMLElement);
  await act(async () => root!.render(<Capture />));
}

const markup = () => renderToStaticMarkup(<FluidProvider>{view}</FluidProvider>);

type Props = Record<string, unknown> & {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (next: boolean) => void;
};

function control(key: string, value: unknown, node: ReactNode = view): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    if (child.props.children) {
      const found = control(key, value, child.props.children);
      if (found) return found;
    }
  }
}

async function press(key: string, value: unknown) {
  const props = control(key, value);
  if (!props || props.disabled || props.loading) throw new Error(`Unavailable control: ${key}=${value}`);
  await act(async () => {
    if (props.onChange) props.onChange(!props.checked);
    else props.onClick!();
  });
}

const toggle = () => press('dataAttr', 'master-automation');
const interval = () => press('data-interval-pill', 60);
const retry = () => press('children', 'Retry');
const methods = () => http.mock.calls.map(([, init]) => init?.method ?? 'GET');

function holdResponse() {
  let release!: (res: Response) => void;
  http.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
  return async (body: unknown) => act(async () => release(Response.json(body)));
}

function expectSettings(enabled: boolean, minutes: number) {
  const html = markup();
  expect(html).toContain(enabled ? '>Enabled<' : '>Paused<');
  expect(html).toContain(`aria-checked="true" data-interval-pill="${minutes}"`);
  expect(html.match(/data-automation-task="/g)).toHaveLength(3);
}

describe('settings request order', () => {
  it.each(['interval', 'pause'])('ignores a late first PATCH after saving %s first', async (first) => {
    await mount();
    const release = holdResponse();
    const intervalFirst = first === 'interval';
    await (intervalFirst ? interval() : toggle());
    http.mockResolvedValueOnce(Response.json(saved({ ...paused, intervalMinutes: 60 })));
    await (intervalFirst ? toggle() : interval());
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH']);
    expectSettings(false, 60);
    await release(saved(intervalFirst ? { ...initial, intervalMinutes: 60 } : paused));
    expectSettings(false, 60);
    expect(markup().includes('Saved')).toBe(!intervalFirst);
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH']);
  });

  it('checks the server when a later rejection hid a successful save', async () => {
    await mount();
    const release = holdResponse();
    await interval();
    http.mockResolvedValueOnce(Response.json({ error: 'Invalid change' }, { status: 400 }));
    await toggle();
    expect(toast.error).toHaveBeenCalledOnce();
    const settings = { ...initial, intervalMinutes: 60 };
    http.mockResolvedValueOnce(Response.json({ settings }));
    await release(saved(settings));
    expectSettings(true, 60);
    expect(markup()).not.toContain('Saved');
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH', 'GET']);
  });

  it('saves in order and clears the previous confirmation when a new save fails', async () => {
    await mount();
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, intervalMinutes: 60 })));
    await interval();
    expectSettings(true, 60);
    expect(markup()).toContain('Saved');
    http.mockResolvedValueOnce(Response.json({ error: 'Invalid change' }, { status: 400 }));
    await toggle();
    expectSettings(true, 60);
    expect(markup()).not.toContain('Saved');
    expect(toast.error).toHaveBeenCalledWith('Settings update failed', { description: 'Invalid change' });
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH']);
    http.mockResolvedValueOnce(Response.json(saved({ ...paused, intervalMinutes: 60 })));
    await toggle();
    expectSettings(false, 60);
  });

  it.each(['all', 'single'])('ignores a stale %s run after a newer task toggle', async (which) => {
    await mount();
    const release = holdResponse();
    if (which === 'all') await press('data-run-all-automation', true);
    else await press('data-run-task', run.taskId);
    const tasks = initial.tasks.map((task) => task.id === run.taskId ? { ...task, enabled: false } : task);
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, tasks })));
    await press('dataAttr', 'task:reconcile_cards');
    await release(ran);
    expect(control('dataAttr', 'task:reconcile_cards')?.checked).toBe(false);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(methods()).toEqual(['GET', 'POST', 'PATCH']);
  });

  it('refreshes a task still marked running without interrupting a newer save', async () => {
    await mount();
    const finishRun = holdResponse();
    await press('data-run-task', run.taskId);
    const finishSave = holdResponse();
    await toggle();
    await finishRun(ran);
    expect(methods()).toEqual(['GET', 'POST', 'PATCH']);
    const tasks = initial.tasks.map((task) =>
      task.id === run.taskId ? { ...task, lastStatus: 'running' as const } : task
    );
    http.mockResolvedValueOnce(Response.json({ settings: { ...paused, recentRuns: [run] } }));
    await finishSave(saved({ ...paused, tasks }));
    expectSettings(false, 30);
    expect(control('data-run-task', run.taskId)?.loading).toBe(false);
    expect(methods()).toEqual(['GET', 'POST', 'PATCH', 'GET']);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it('ignores a late reconciliation GET after a run publishes newer settings', async () => {
    await mount();
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const release = holdResponse();
    await toggle();
    expect(markup()).toContain('Could not confirm');
    http.mockResolvedValueOnce(Response.json({ ...ran, settings: { ...paused, intervalMinutes: 60 } }));
    await press('data-run-task', run.taskId);
    await release({ settings: initial });
    expectSettings(false, 60);
    expect(markup()).not.toContain('Retry');
    expect(onSnapshot).toHaveBeenCalledWith(snapshot);
    expect(methods()).toEqual(['GET', 'PATCH', 'GET', 'POST']);
  });
});

describe('uncertain settings saves', () => {
  it.each(['offline', 502, 504])('checks a committed pause after losing the response (%s)', async (failure) => {
    await mount();
    if (typeof failure === 'number') {
      http.mockResolvedValueOnce(Response.json({ error: 'Gateway error' }, { status: failure }));
    } else {
      http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    }
    const release = holdResponse();
    await toggle();
    expect(markup()).toContain('Could not confirm the save');
    expectSettings(true, 30);
    expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
    expect(http.mock.calls[1][1]?.body).toBe(JSON.stringify({ enabled: false }));
    expect(http.mock.calls[2][0]).toBe('/api/automation/settings');
    await release({ settings: paused });
    expectSettings(false, 30);
    expect(markup()).toContain('The server now shows your change');
    expect(markup()).not.toMatch(/Retry|Saved/);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('retries verification without resending when the first check fails', async () => {
    await mount();
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ settings: paused }));
    await toggle();
    expectSettings(true, 30);
    expect(markup()).toContain('role="alert"');
    expect(markup()).toContain('Retry to check');
    await retry();
    expectSettings(false, 30);
    expect(methods()).toEqual(['GET', 'PATCH', 'GET', 'GET']);
  });

  it('offers to resend the exact task change only after a read shows it did not apply', async () => {
    await mount();
    const tasks = initial.tasks.map((task) => task.id === run.taskId ? { ...task, enabled: false } : task);
    http.mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(Response.json({ settings: initial }))
      .mockResolvedValueOnce(Response.json(saved({ ...initial, tasks })));
    await press('dataAttr', 'task:reconcile_cards');
    expect(control('dataAttr', 'task:reconcile_cards')?.checked).toBe(true);
    expect(markup()).toContain('Retry to save');
    expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
    await retry();
    expect(methods()).toEqual(['GET', 'PATCH', 'GET', 'PATCH']);
    expect(http.mock.calls[3][1]?.body).toBe(JSON.stringify({ tasks: { reconcile_cards: false } }));
    expect(control('dataAttr', 'task:reconcile_cards')?.checked).toBe(false);
    expect(markup()).not.toContain('role="alert"');
  });
});

describe('automation response validation', () => {
  it.each([
    ['empty', Response.json({})],
    ['offline', new TypeError('Failed to fetch')],
    ['503', new Response(null, { status: 503 })],
  ] as const)('renders Retry instead of invented settings on %s GET', async (_, response) => {
    await mount(response);
    const html = markup();
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not load automation settings');
    expect(html).toContain('Retry');
    expect(html).not.toMatch(/Paused|Manual only|No maintenance tasks|data-toggle="master-automation"/);
    expect(control('data-run-all-automation', true)?.disabled).toBe(true);
    http.mockResolvedValueOnce(Response.json({ settings: initial }));
    await retry();
    expectSettings(true, 30);
    expect(markup()).not.toContain('role="alert"');
    expect(methods()).toEqual(['GET', 'GET']);
  });

  it.each([
    { ok: false },
    { ok: true },
    { ok: true, settings: {} },
    { ok: false, settings: paused },
  ])('preserves the last settings on malformed PATCH %j', async (response) => {
    await mount();
    http.mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json({ settings: initial }));
    await interval();
    expectSettings(true, 30);
    expect(markup()).toContain('Retry to save');
    expect(markup()).not.toContain('Saved');
    expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
  });

  it.each([
    null, [], 'invalid', initial, { ok: false, settings: initial }, { settings: [] },
    { settings: { ...initial, enabled: 'false' } },
    { settings: { ...initial, intervalMinutes: '60' } },
    { settings: { ...initial, intervalMinutes: -1 } },
    { settings: { ...initial, intervalMinutes: 1.5 } },
    { settings: { ...initial, intervalMinutes: 1441 } },
    { settings: { ...initial, tasks: {} } },
    { settings: { ...initial, tasks: [] } },
    { settings: { ...initial, tasks: [null] } },
    { settings: { ...initial, tasks: [{ ...initial.tasks[0], enabled: null }] } },
    { settings: { ...initial, tasks: [{ ...initial.tasks[0], id: '' }] } },
    { settings: { ...initial, tasks: [initial.tasks[0], initial.tasks[0]] } },
    { settings: { ...initial, recentRuns: [{}] } },
  ].map((body) => [body] as const))('rejects invalid settings payload %# before normalization', async (body) => {
    http.mockResolvedValueOnce(Response.json(body));
    await expect(pr11Api.getAutomationSettings()).rejects.toThrow(/automation settings/);
  });

  it.each([0, 1440])('accepts a server cadence of %i minutes', async (intervalMinutes) => {
    http.mockResolvedValueOnce(Response.json({ settings: { ...initial, intervalMinutes } }));
    expect((await pr11Api.getAutomationSettings()).intervalMinutes).toBe(intervalMinutes);
  });

  it.each([
    { ...ran, settings: null }, { ...ran, ok: false, settings: paused },
    { ...ran, runs: [null] }, { ...ran, snapshot: {} }, { ...ran, runs: [{ ...run, status: 'error' }] },
  ])('does not publish a bad run or its snapshot and allows retrying a bad refresh %#', async (response) => {
    await mount();
    http.mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json({ settings: null }))
      .mockResolvedValueOnce(Response.json({ settings: paused }));
    await press('data-run-all-automation', true);
    expectSettings(true, 30);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(markup()).toContain('Could not load automation settings');
    await retry();
    expectSettings(false, 30);
    expect(methods()).toEqual(['GET', 'POST', 'GET', 'GET']);
  });
});

describe('PR #12 Round 5 — Settings late-pause notice race, unmount/remount, and slow-read recovery', () => {
  it('reconciles a late Pause even after a concurrent uncertain interval save set a confirmation notice (Codex R5 #10)', async () => {
    await mount();
    // 1. Pause PATCH is held in flight
    const releasePause = holdResponse();
    await toggle();
    // 2. Interval 60m PATCH loses its response -> triggers reconcile GET seeing { enabled: true, 60m } + info notice
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const committedInterval = { ...initial, intervalMinutes: 60 };
    http.mockResolvedValueOnce(Response.json({ settings: committedInterval }));
    await interval();
    expectSettings(true, 60);
    expect(markup()).toContain('The server now shows your change');

    // 3. Now Pause commits on server -> coordinator MUST NOT discard the pending reconcile due to notice!
    const finalState = { ...paused, intervalMinutes: 60 };
    http.mockResolvedValueOnce(Response.json({ settings: finalState }));
    await releasePause(saved(finalState));
    expectSettings(false, 60);
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH', 'GET', 'GET']);
  });

  it('reconciles a late Pause that finishes while the interval reconcile GET is still in flight and returns stale enabled state', async () => {
    await mount();
    const releasePause = holdResponse();
    await toggle();
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const releaseReconcileGet = holdResponse();
    await interval();
    expect(markup()).toContain('Could not confirm the save');

    // Pause finishes BEFORE reconcile GET returns
    const finalState = { ...paused, intervalMinutes: 60 };
    await releasePause(saved(finalState));
    // Reconcile GET returns stale enabled: true -> triggers clean follow-up GET with finalState
    http.mockResolvedValueOnce(Response.json({ settings: finalState }));
    await releaseReconcileGet({ settings: { ...initial, intervalMinutes: 60 } });
    expectSettings(false, 60);
    expect(methods()).toEqual(['GET', 'PATCH', 'PATCH', 'GET', 'GET']);
  });

  it.each(['pause-reopen', 'change-reopen'] as const)(
    'delivers an in-flight %s PATCH completion to a remounted AutomationSettingsView after unmount/remount',
    async (mode) => {
      await mount();
      const releasePatch = holdResponse();
      if (mode === 'pause-reopen') await toggle();
      else await interval();

      // Unmount (switch to Health) while PATCH is still held
      await act(async () => root?.unmount());
      root = undefined;

      // Remount (switch back to Settings): initial GET finishes BEFORE PATCH commits, returning pre-PATCH state
      await mount(Response.json({ settings: initial }));
      expectSettings(true, 30);

      // Now release held PATCH -> remounted view MUST update immediately!
      const expected = mode === 'pause-reopen' ? paused : { ...initial, intervalMinutes: 60 };
      await releasePatch(saved(expected));
      expectSettings(expected.enabled, expected.intervalMinutes);
      expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
    }
  );

  it('ignores a stale remount GET that resolves AFTER the held pre-unmount Pause PATCH already committed', async () => {
    await mount();
    const releasePause = holdResponse();
    await toggle();

    await act(async () => root?.unmount());
    root = undefined;

    // Remount with initial GET also held
    const releaseRemountGet = holdResponse();
    function Capture() {
      view = AutomationSettingsView({ snapshot, providerCatalog, onSnapshot });
      return null;
    }
    root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));

    // Held Pause PATCH finishes first -> remounted view shows Paused immediately
    await releasePause(saved(paused));
    expectSettings(false, 30);

    // Stale remount GET returns pre-PATCH enabled state -> MUST NOT overwrite Paused!
    await releaseRemountGet({ settings: initial });
    expectSettings(false, 30);
  });

  it('reconciles via GET on remounted view when a held pre-unmount Pause PATCH fails uncertainly (504)', async () => {
    await mount();
    let rejectPause!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise<Response>((resolve) => { rejectPause = resolve; }));
    await toggle();

    await act(async () => root?.unmount());
    root = undefined;

    await mount(Response.json({ settings: initial }));
    expectSettings(true, 30);

    // Held Pause returns 504 -> triggers reconcile GET seeing paused on server
    http.mockResolvedValueOnce(Response.json({ settings: paused }));
    await act(async () => rejectPause(new Response(null, { status: 504 })));
    expectSettings(false, 30);
    expect(markup()).toContain('The server now shows your change');
    expect(methods()).toEqual(['GET', 'PATCH', 'GET', 'GET']);
  });

  it('shows non-blocking slow-read Still loading banner + Retry after 15s for initial read-only GET only', async () => {
    vi.useFakeTimers();
    const releaseSlowGet = holdResponse();
    function Capture() {
      view = AutomationSettingsView({ snapshot, providerCatalog, onSnapshot });
      return null;
    }
    root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));

    expect(markup()).not.toContain('data-settings-slow-load');
    await act(async () => {
      vi.advanceTimersByTime(SETTINGS_SLOW_READ_MS);
    });
    expect(markup()).toContain('data-settings-slow-load');
    expect(markup()).toContain('Still loading automation settings');
    expect(markup()).toContain('data-retry-settings-load');

    // Click Retry -> fires fresh read-only GET, loads cleanly, and ignores the stalled first GET
    http.mockResolvedValueOnce(Response.json({ settings: { ...initial, intervalMinutes: 60 } }));
    await press('data-retry-settings-load', true);
    expectSettings(true, 60);
    expect(markup()).not.toContain('data-settings-slow-load');
    expect(methods()).toEqual(['GET', 'GET']);

    await releaseSlowGet({ settings: initial });
    expectSettings(true, 60);
  });

  it('Codex R6 Medium #10: reconciles late committed Pause immediately even while a superseded slow initial GET is still stalled', async () => {
    vi.useFakeTimers();
    const releaseSlowInitialGet = holdResponse();
    function Capture() {
      view = AutomationSettingsView({ snapshot, providerCatalog, onSnapshot });
      return null;
    }
    root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));

    // Initial GET stalls 15s -> Retry succeeds with Enabled@30 while initial GET stays hanging
    await act(async () => {
      vi.advanceTimersByTime(SETTINGS_SLOW_READ_MS);
    });
    http.mockResolvedValueOnce(Response.json({ settings: initial }));
    await press('data-retry-settings-load', true);
    expectSettings(true, 30);

    // Start delayed Pause PATCH (seq 3)
    const releasePause = holdResponse();
    await toggle();

    // Commit 60m PATCH (seq 4) returning 500 -> triggers verify GET returning Enabled@60
    const enabled60 = { ...initial, intervalMinutes: 60 };
    const paused60 = { ...paused, intervalMinutes: 60 };
    http
      .mockResolvedValueOnce(new Response('Internal error', { status: 500 }))
      .mockResolvedValueOnce(Response.json({ settings: enabled60 }));
    await interval();
    expectSettings(true, 60);

    // Now delayed Pause resolves with Paused@60 while initial GET #1 is STILL hanging!
    // Reconciliation GET MUST fire immediately (without waiting for obsolete GET #1) and display Paused@60.
    http.mockResolvedValueOnce(Response.json({ settings: paused60 }));
    await releasePause(saved(paused60));
    expectSettings(false, 60);

    // Finally settling obsolete GET #1 must not revert Paused@60
    await releaseSlowInitialGet({ settings: initial });
    expectSettings(false, 60);
  });
});

describe('tidying plan offered while none is picked', () => {
  const suggested = {
    ...initial, providerNote: 'Tidying waits for you to pick a plan.',
    suggestedPlan: { provider: 'codex-main', model: 'gpt-mini', effort: null, displayName: 'Codex', profile: 'local' },
  };

  it('says what tidying sends and saves the offered plan only when the person taps it', async () => {
    await mount(Response.json({ settings: suggested }));
    const html = markup();
    expect(html).toContain('Tidying sends the text of waiting messages to the plan you pick');
    expect(html).toContain('Use Codex');
    expect(http.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET']);
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, provider: 'codex-main', model: 'gpt-mini' })));
    await press('data-use-suggested-plan', true);
    const [, init] = http.mock.calls[1];
    expect(init?.method).toBe('PATCH');
    // The pick names the T3 profile the offer was made under.
    expect(JSON.parse(String(init?.body))).toMatchObject({ provider: 'codex-main', model: 'gpt-mini', effort: null, profile: 'local' });
    expect(markup()).not.toContain('Use Codex');
  });

  it('drops a plan list from another T3 profile and reads the settings and lists again', async () => {
    const refresh = vi.fn();
    const props = { providerCatalogProfile: 'B', onRefreshCatalog: refresh };
    http.mockResolvedValueOnce(Response.json({ settings: { ...initial, profile: 'A' } }));
    http.mockResolvedValue(Response.json({ settings: { ...initial, profile: 'A' } }));
    function Capture() {
      view = AutomationSettingsView({ snapshot, providerCatalog, onSnapshot, ...props });
      return null;
    }
    root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));
    // The list was read under B and these settings under A: nothing is offered from it.
    expect(control('triggerVariant', 'field')?.entries).toEqual([]);
    expect(refresh).toHaveBeenCalledWith(true);
    expect(methods().filter((m) => m === 'GET').length).toBeGreaterThan(1);
    // Once the settings name B too, B's list is shown.
    http.mockResolvedValue(Response.json({ settings: { ...initial, profile: 'B' } }));
    props.onRefreshCatalog = vi.fn();
    await act(async () => root!.render(<Capture />));
    expect((control('triggerVariant', 'field')?.entries as unknown[]).length).toBe(providerCatalog.length);
  });

  it('does not show an offer that does not name its T3 profile', async () => {
    const { profile: _dropped, ...unnamed } = suggested.suggestedPlan;
    await mount(Response.json({ settings: { ...suggested, suggestedPlan: unnamed } }));
    expect(markup()).not.toContain('Use Codex');
  });
});

describe('what tidying sends, beside the plan picker', () => {
  it('says it with a plan picked too, including the move to another plan', async () => {
    await mount(Response.json({ settings: { ...initial, provider: 'slot', model: 'm' } }));
    expect(markup()).toContain("Tidying sends the text of waiting messages to the plan you pick, and to another of your plans when that one can&#x27;t run.");
    expect(markup()).not.toContain('One subscription powers every task below');
  });
});
