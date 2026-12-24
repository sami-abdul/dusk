import { act, Children, isValidElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationSettingsView,
  type AutomationSettingsViewProps,
  resetAutomationSettingsCoordinatorForTest,
  SETTINGS_SLOW_READ_MS,
} from '@/components/AutomationSettingsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import { OnboardingSettingsEntry } from '@/components/onboarding/OnboardingSettingsEntry';
import { TidyingPlanSection } from '@/components/settings/TidyingPlanSection';
import { useBringIntoView } from '@/hooks/useBringIntoView';
import { FluidProvider } from '@/lib/fluid-provider';
import { SETTINGS_PARTS } from '@/lib/location-links';
import { pr11Api } from '@/lib/pr11-api';
import { tidyNow } from '@/lib/tidy-now';
import type { AutomationSettingsState } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';

// It needs a page in a browser. Here counts where it is sent.
vi.mock('@/hooks/useBringIntoView', () => ({ useBringIntoView: vi.fn() }));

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
const initial: AutomationSettingsState = {
  enabled: true, intervalMinutes: 30, provider: '', model: '', effort: null, updatedAt: null, providerNote: null, suggestedPlan: null, profile: 'local', sorting: false,
  tasks: ['reconcile_cards', 'reconcile_comms', 'triage_degraded_health'].map((id) => ({
    id, label: id, enabled: true, description: 'What it does', lastStatus: 'idle',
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
const openSettings = vi.fn();
/** The app gives the view the button that the sidebar has too. */
const button = { tidying: false, onClick: () => void tidyNow({ show: onSnapshot, openSettings }) };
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
function Capture({ state = snapshot }: { state?: DashboardSnapshot }) {
  view = AutomationSettingsView({ snapshot: state, onSnapshot, tidyNow: button });
  return null;
}

async function mount(response: Response | Error = Response.json({ settings: initial })) {
  if (response instanceof Error) http.mockRejectedValueOnce(response);
  else http.mockResolvedValueOnce(response);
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

/** What the part with the plans is given. */
function planSection(node: ReactNode = view): Props {
  const inside = (at: ReactNode): Props[] => Children.toArray(at).filter(isValidElement<Props>)
    .flatMap(({ type, props }) => (type === TidyingPlanSection ? [props] : inside(props.children)));
  return inside(node)[0];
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
  expect(html).toContain(enabled ? '>On<' : '>Off<');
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
    // What a run of everything did is done, so that is said all the same. Of two snapshots the page keeps the newer one.
    const said = which === 'all' ? 1 : 0;
    expect(onSnapshot).toHaveBeenCalledTimes(said);
    expect(toast.success).toHaveBeenCalledTimes(said);
    expect(methods()).toEqual(['GET', 'POST', 'PATCH']);
  });

  it('says of a part that it is running already, and not that it failed', async () => {
    const info = vi.spyOn(toast, 'info').mockReturnValue('info');
    await mount();
    const busy = { ...run, status: 'skipped', summary: '“Clear old asks” is running already.' };
    http.mockResolvedValueOnce(Response.json({ ...ran, runs: [busy], run: busy, summary: busy.summary }));
    await press('data-run-task', run.taskId);
    expect(info).toHaveBeenCalledWith('Tidying is running already', { description: busy.summary });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('takes in what a run changed that the button in the sidebar started', async () => {
    await mount();
    const finish = holdResponse();
    await act(async () => button.onClick());
    expect(control('data-run-task', run.taskId)?.disabled).toBe(true);
    await finish(ran);
    expect(control('data-run-task', run.taskId)?.disabled).toBe(false);
    expect(control('data-recent-runs-toggle', true)).toBeDefined();
    expect(markup()).toContain('Recent runs');
    expect(methods()).toEqual(['GET', 'POST']);
  });

  it('lets "Tidy now" be pressed with every part turned off, which then says so', async () => {
    await mount(Response.json({ settings: { ...initial, tasks: initial.tasks.map((task) => ({ ...task, enabled: false })) } }));
    expect(control('data-run-all-automation', true)?.disabled).toBe(false);
  });

  it('names what ran and leaves the result to say what came of it', async () => {
    await mount();
    const nothing = { ...run, summary: 'No old asks to clear.' };
    http.mockResolvedValueOnce(Response.json({ ...ran, runs: [nothing], run: nothing, summary: nothing.summary }));
    await press('data-run-task', run.taskId);
    expect(toast.success).toHaveBeenCalledWith('reconcile_cards', { description: nothing.summary });
  });

  it('says on the row of a part that can do nothing what it waits for, and nothing of its runs', async () => {
    const waitsFor = 'Pick a plan to get summaries.';
    const tasks = initial.tasks.map((task) => (task.id !== run.taskId ? task
      : { ...task, waitsFor, lastStatus: 'error' as const, lastRunAt: snapshot.syncedAt, lastSummary: 'Wrote 2 summaries.', lastError: 'It stopped.' }));
    await mount(Response.json({ settings: { ...initial, tasks } }));
    const row = () => markup().split('data-automation-task="').find((part) => part.startsWith(run.taskId))!;
    expect(row()).toContain(waitsFor);
    expect(row()).not.toMatch(/Failed|Last run|Wrote 2|It stopped|Run now|urgent-edge/);
    expect(row()).toContain(`task:${run.taskId}`);
    expect(markup().match(/Run now/g)).toHaveLength(2);
    // Switched off by the person, it waits for nothing.
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, tasks: tasks.map((task) => ({ ...task, enabled: task.id !== run.taskId })) })));
    await press('dataAttr', `task:${run.taskId}`);
    expect(row()).not.toMatch(/Pick a plan|Failed|Run now/);
  });

  it('says what a part waits for that an older window started', async () => {
    const info = vi.spyOn(toast, 'info').mockReturnValue('info');
    await mount();
    const waitsFor = 'Pick a plan to get summaries.';
    const settings = { ...initial, tasks: initial.tasks.map((task) => (task.id === run.taskId ? { ...task, waitsFor } : task)) };
    const waited = { ...run, status: 'skipped', summary: waitsFor };
    http.mockResolvedValueOnce(Response.json({ ok: true, settings, runs: [waited], run: waited, summary: waitsFor, snapshot }));
    await press('data-run-task', run.taskId);
    expect(info).toHaveBeenCalledWith('reconcile_cards', { description: waitsFor });
    expect(toast.success).not.toHaveBeenCalled();
    expect(control('data-run-task', run.taskId)).toBeUndefined();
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

  it('goes on checking an unconfirmed save when the tidying plans ask for the settings again', async () => {
    await mount();
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const release = holdResponse();
    await interval();
    const reload = () => act(async () => (planSection().onReload as () => void)());
    // Overtakes the check, and answers for it.
    http.mockResolvedValueOnce(Response.json({ settings: initial }));
    await reload();
    expect(markup()).toContain('The server does not show your change. Retry to save it again.');
    await release({ settings: initial });
    // The Retry stays when Check again is pressed later too.
    http.mockResolvedValueOnce(Response.json({ settings: initial }));
    await reload();
    expect(markup()).toContain('Retry to save it again.');
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, intervalMinutes: 60 })));
    await retry();
    expectSettings(true, 60);
    http.mockResolvedValueOnce(Response.json({ settings: { ...initial, intervalMinutes: 60 } }));
    await reload();
    expect(markup()).not.toContain('Retry');
  });

  // What was pressed can stand far below the note, as the plan's button does on a phone.
  it('keeps the note in sight while a change is not saved, and leaves the keyboard room under it', async () => {
    const stays = () => /role="alert" class="[^"]*\bsticky\b/.test(markup());
    const room = () => /data-settings-view="true" class="[^"]*\bscroll-pt-/.test(markup());
    await mount();
    http.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json({ settings: initial }));
    await interval();
    expect(markup()).toContain('Retry to save it again.');
    expect([stays(), room()]).toEqual([true, true]);
    // Saved after all, so nothing is left to press.
    http.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json({ settings: { ...initial, intervalMinutes: 60 } }));
    await retry();
    expect(markup()).toContain('The server now shows your change');
    expect([stays(), room()]).toEqual([false, false]);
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
    expect(html).toContain('Could not load these settings');
    expect(html).toContain('Retry');
    expect(html).not.toMatch(/Only by hand|What tidying does|data-toggle="master-automation"/);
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
    await expect(pr11Api.getAutomationSettings()).rejects.toThrow('The answer could not be read.');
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
    expect(markup()).toContain('Could not load these settings');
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
      view = AutomationSettingsView({ snapshot, onSnapshot, tidyNow: button });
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
      view = AutomationSettingsView({ snapshot, onSnapshot, tidyNow: button });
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
    expect(markup()).toContain('Still loading these settings');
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
      view = AutomationSettingsView({ snapshot, onSnapshot, tidyNow: button });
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

describe('tidying that ran or was changed elsewhere', () => {
  const at = (minute: number) => `2026-01-01T00:0${minute}:00.000Z`;
  const known = { ...initial, updatedAt: at(1) };
  const answer = (settings: AutomationSettingsState) => Response.json({ settings });
  /** The live state came in once more, and names when tidying last ran or was changed. */
  const state = (tidyingUpdatedAt: string | null) => act(async () => root!.render(<Capture state={{ ...snapshot, tidyingUpdatedAt }} />));

  it('is on the page with the next state, without a word', async () => {
    await mount(answer(known));
    const runs = () => /Recent runs.*?\((\d+)\)/s.exec(markup())?.[1];
    expect(runs()).toBe('0');
    http.mockResolvedValueOnce(answer({ ...known, enabled: false, intervalMinutes: 60, recentRuns: [run], updatedAt: at(2) }));
    await state(at(2));
    expectSettings(false, 60);
    expect(runs()).toBe('1');
    expect(markup()).not.toMatch(/role="alert"|Saved/);
    expect(methods()).toEqual(['GET', 'GET']);
  });

  it('is not asked for while the page has the newest, or the server says nothing of it', async () => {
    await mount(answer(known));
    for (const said of [at(1), at(0), null]) await state(said);
    expect(methods()).toEqual(['GET']);
  });

  it('is asked for once for each state when the server goes on giving older settings', async () => {
    await mount(answer(known));
    http.mockImplementation(async () => answer(known));
    await state(at(2));
    expect(methods()).toEqual(['GET', 'GET']);
  });

  it('leaves the page as it is when that read fails, and tries again with the next state', async () => {
    await mount(answer(known));
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await state(at(2));
    expectSettings(true, 30);
    expect(markup()).not.toContain('role="alert"');
    http.mockResolvedValueOnce(answer({ ...paused, updatedAt: at(2) }));
    await state(at(2));
    expectSettings(false, 30);
  });

  it('never undoes what the person is changing on this page', async () => {
    await mount(answer(known));
    const read = holdResponse();
    await state(at(2));
    const save = holdResponse();
    await interval();
    // That read began before the change, so its answer is old. While the change is on its way nothing else is asked.
    await read({ settings: { ...known, updatedAt: at(2) } });
    await state(at(3));
    expect(methods()).toEqual(['GET', 'GET', 'PATCH']);
    await save(saved({ ...known, intervalMinutes: 60, updatedAt: at(4) }));
    expectSettings(true, 60);
    expect(markup()).toContain('Saved');
    expect(methods()).toEqual(['GET', 'GET', 'PATCH']);
  });

  it('is asked for once more after a read that was on its way when it was named, and not over and over', async () => {
    await mount(answer(known));
    const read = holdResponse();
    await state(at(2));
    await state(at(3));
    http.mockImplementation(async () => answer(known));
    // The server answered that read before the change.
    await read({ settings: known });
    expect(methods()).toEqual(['GET', 'GET', 'GET']);
    http.mockResolvedValueOnce(answer({ ...paused, updatedAt: at(3) }));
    await state(at(3));
    expectSettings(false, 30);
  });

  it('is asked for after a save that was on its way when it was named and that the server refused', async () => {
    await mount(answer(known));
    let refuse!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise<Response>((resolve) => { refuse = resolve; }));
    await interval();
    await state(at(2));
    expect(methods()).toEqual(['GET', 'PATCH']);
    http.mockResolvedValueOnce(answer({ ...paused, updatedAt: at(2) }));
    await act(async () => refuse(Response.json({ error: 'Invalid change' }, { status: 400 })));
    expectSettings(false, 30);
    expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
  });

  it('is asked for again when a save made the read of it old and was then refused', async () => {
    await mount(answer(known));
    const read = holdResponse();
    await state(at(2));
    let refuse!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise<Response>((resolve) => { refuse = resolve; }));
    await interval();
    await read({ settings: { ...paused, updatedAt: at(2) } });
    expectSettings(true, 30);
    http.mockResolvedValueOnce(answer({ ...paused, updatedAt: at(2) }));
    await act(async () => refuse(Response.json({ error: 'Invalid change' }, { status: 400 })));
    expectSettings(false, 30);
    expect(methods()).toEqual(['GET', 'GET', 'PATCH', 'GET']);
  });

  it('is on the page also while a run that was started here goes on, and the result of that run then counts', async () => {
    await mount(answer(known));
    const finish = holdResponse();
    await press('data-run-all-automation', true);
    http.mockResolvedValueOnce(answer({ ...known, intervalMinutes: 60, updatedAt: at(2) }));
    await state(at(2));
    expectSettings(true, 60);
    expect(methods()).toEqual(['GET', 'POST', 'GET']);
    await finish({ ...ran, settings: { ...paused, intervalMinutes: 60, recentRuns: [run], updatedAt: at(3) } });
    expectSettings(false, 60);
    expect(methods()).toEqual(['GET', 'POST', 'GET']);
  });

  it('keeps the Retry of a change that is not saved, and drops it once the server has the change', async () => {
    await mount(answer(known));
    http.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(answer(known));
    await interval();
    expect(markup()).toContain('Retry to save it again.');
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await state(at(2));
    expect(markup()).toContain('Retry to save it again.');
    http.mockResolvedValueOnce(answer({ ...known, updatedAt: at(2) }));
    await state(at(2));
    expect(markup()).toContain('Retry to save it again.');
    http.mockResolvedValueOnce(answer({ ...known, intervalMinutes: 60, updatedAt: at(3) }));
    await state(at(3));
    expectSettings(true, 60);
    expect(markup()).not.toContain('Retry');
  });

  it('takes back that the settings could not be read, once they were', async () => {
    await mount(answer(known));
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => (planSection().onReload as () => void)());
    expect(markup()).toContain('Could not load these settings.');
    http.mockResolvedValueOnce(answer({ ...paused, updatedAt: at(2) }));
    await state(at(2));
    expectSettings(false, 30);
    expect(markup()).not.toContain('role="alert"');
  });
});

describe('a place that Search opens while Settings is open', () => {
  type Place = Partial<AutomationSettingsViewProps>;
  function Capture({ to }: { to: Place }) {
    view = AutomationSettingsView({ snapshot, onSnapshot, ...to });
    return null;
  }
  const go = (to: Place) => act(async () => root!.render(<Capture to={to} />));
  const tab = () => /aria-selected="true"[^>]*data-settings-tab="(\w+)"|data-settings-tab="(\w+)"[^>]*aria-selected="true"/.exec(markup())?.slice(1).find(Boolean);

  beforeEach(async () => {
    http.mockResolvedValueOnce(Response.json({ settings: initial }));
    root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    await go({ initialSection: 'general', part: 'voice', visit: 1 });
  });

  it('keeps the note and the Retry of a change that is not saved', async () => {
    http.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json({ settings: initial }));
    await interval();
    await go({ initialSection: 'general', part: 'alerts', visit: 2 });
    expect(markup()).toContain('Retry to save it again.');
    // Nothing on the page began anew.
    expect(methods()).toEqual(['GET', 'PATCH', 'GET']);
  });

  it('is on the page under its mark, whichever part it is', async () => {
    await go({
      snapshot: { ...snapshot, contextVisibility: {
        contexts: [{ contextId: 'work', label: 'Work', description: null, workspaceIds: [], hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null }],
        hiddenContextIds: [], hiddenWorkspaceIds: [],
      } },
      intro: <OnboardingSettingsEntry onReplay={() => {}} onRestart={() => {}} />,
    });
    for (const mark of Object.values(SETTINGS_PARTS)) expect(markup().split(` ${mark}`).length - 1, mark).toBe(1);
  });

  it('opens its tab, and goes to a part, the plans or a tool there, once, also after the person went to another tab', async () => {
    http.mockImplementation(async () => Response.json({}));
    const press = (index: number) => act(async () => (control('aria-label', 'Settings sections')!.onSelect as (index: number) => void)(index));
    const sentTo = () => vi.mocked(useBringIntoView).mock.lastCall!.slice(1);
    expect(sentTo()).toEqual(['[data-settings-voice]', 1]);
    await go({ initialSection: 'connectors', openTool: 'jira', visit: 2 });
    expect([tab(), control('openTool', 'jira')?.visit]).toEqual(['connectors', 2]);
    expect(sentTo()).toEqual(['[data-onb-service="jira"], [data-no-jira]', 2]);
    await press(3);
    expect([tab(), sentTo()]).toEqual(['about', [null, 2]]);
    await go({ initialSection: 'connectors', openTool: 'jira', visit: 3 });
    expect([tab(), control('openTool', 'jira')?.visit]).toEqual(['connectors', 3]);
    expect(sentTo()).toEqual(['[data-onb-service="jira"], [data-no-jira]', 3]);
    await go({ initialSection: 'general', part: 'tidying-plan', visit: 4 });
    expect([tab(), sentTo()]).toEqual(['general', ['[data-tidying-plan]', 4]]);
    // Another tab and back is no wish to go there again.
    await press(1);
    await press(0);
    expect([tab(), sentTo()]).toEqual(['general', [null, 4]]);
  });
});

describe('the plan the Settings page saves', () => {
  it('saves a pick with the T3 profile its list was read under, and says so', async () => {
    await mount();
    const section = planSection;
    expect(section().saved).toBeUndefined();
    http.mockResolvedValueOnce(Response.json(saved({ ...initial, provider: 'codex-main', model: 'gpt-mini' })));
    await act(async () => (section().onSave as (change: unknown) => void)({ provider: 'codex-main', model: 'gpt-mini', effort: null, profile: 'local' }));
    const [url, init] = http.mock.calls[1];
    expect([url, init?.method]).toEqual(['/api/automation/settings', 'PATCH']);
    expect(JSON.parse(String(init?.body))).toEqual({ provider: 'codex-main', model: 'gpt-mini', effort: null, profile: 'local' });
    expect(section()).toMatchObject({ saved: 'Plan saved', saving: false, settings: { provider: 'codex-main', model: 'gpt-mini' } });
  });

  it('reads the settings again, and asks for the list of providers again, when the two name different T3 profiles', async () => {
    const refresh = vi.fn();
    http.mockImplementation(async () => Response.json({ settings: { ...initial, profile: 'A' } }));
    function Capture() {
      view = AutomationSettingsView({ snapshot, onSnapshot, providerCatalogProfile: 'B', onRefreshCatalog: refresh });
      return null;
    }
    root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));
    expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
    // Once each: a server that goes on naming A is not asked over and over.
    expect(methods()).toEqual(['GET', 'GET']);
  });
});
