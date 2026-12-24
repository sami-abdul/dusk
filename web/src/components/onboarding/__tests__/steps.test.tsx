import { BRAND, machineClusterId, T3_SETUP_GUIDANCE, TIDYING_ASK, TIDYING_DISCLOSURE } from '@dusk/shared';
import { readFileSync } from 'node:fs';
import { act, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorSetupResponse, ConnectorSetupService } from '@dusk/shared';
import { ToolList } from '../../connectors/ToolRow';
import { ToolScan } from '../../connectors/ToolScan';
import type { Tools, ToolsApi } from '../../connectors/useTools';
import { whatsappPlace } from '../../connectors/whatsapp-slot';
import { WhatsAppSetupRow } from '../../whatsapp/WhatsAppSetupRow';
import { ConnectorsStep, PREVIEW_TEXT } from '../ConnectorsStep';
import { CONNECT_COPY, ConnectT3Step } from '../ConnectT3Step';
import { flowReducer, initialFlowState, type FlowState } from '../flow-state';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { idleScan, type ScanState } from '../import-plan';
import {
  defaultOnboardingPreferences,
  mergePreferences,
  type OnboardingMode,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
} from '../onboarding-types';
import { phoneAddress } from '../phone-address';
import { PhoneDialog, PhoneReminder } from '../PhoneReminder';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { T3SetupMap } from '../T3SetupMap';
import { TidyingStep } from '../TidyingStep';
import { PlanCards } from '../../tidying/PlanCards';
import { claudePick, codexPick, scanResult } from './fixtures';
import {
  byAttr,
  byType,
  call,
  click,
  findAll,
  hasAttr,
  key,
  mount,
  press,
  reply,
  settle,
  stubWindow,
  type,
  unmountAll,
  type Mounted,
} from './harness';

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Mounts a screen with its preferences held in state, the way the flow holds them. */
function withPrefs(initial: OnboardingPreferences) {
  const changes: OnboardingPreferencesPatch[] = [];
  const box = { prefs: initial, changes };
  const usePrefs = () => {
    const [prefs, setPrefs] = useState(initial);
    box.prefs = prefs;
    const onPrefsChange = (patch: OnboardingPreferencesPatch) => {
      changes.push(patch);
      setPrefs((current) => mergePreferences(current, patch));
    };
    return { prefs, onPrefsChange };
  };
  return { box, usePrefs };
}

describe('screen 3: import preview', () => {
  const ready: ScanState = { status: 'ready', result: scanResult(), error: null };
  const onRescan = vi.fn();
  const onContinue = vi.fn();

  function mountImport(scan: ScanState = ready) {
    const { box, usePrefs } = withPrefs(defaultOnboardingPreferences());
    return mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return ImportPreviewStep({ scan, prefs, onPrefsChange, onRescan, touch: false, onContinue, onBack: vi.fn() });
    }).then((screen) => ({ screen, box }));
  }

  it('shows what the read-only scan found, and says what to do on this screen', async () => {
    const { screen } = await mountImport();
    const html = screen.markup();
    expect(html).toContain('4 asks were buried under later agent turns.');
    expect(html).toContain('Rename or merge them if you like, then press Import.');
    expect(html).toContain('38 agent threads left out');
    expect(html).not.toContain('subagents');
    expect(html).toContain('Rename or merge below');
    for (const label of ['Payments API', 'Mobile Checkout', 'Design System', 'Nothing in T3 is changed.']) expect(html).toContain(label);
  });

  it('says nothing about tidying or plans, which have a screen of their own', async () => {
    const states: ScanState[] = [ready, idleScan, { status: 'error', result: null, error: 'down' }, { status: 'ready', result: scanResult({ clusters: [] }), error: null }];
    for (const scan of states) {
      const html = (await mountImport(scan)).screen.markup();
      expect(html).not.toMatch(/tidy|subscription|\bplans?\b|Codex|Claude|% left/i);
    }
  });

  it('asks for a rename or a merge only where there is something to rename or merge', async () => {
    const copy = async (count: number) => {
      const scan: ScanState = { status: 'ready', result: scanResult({ clusters: scanResult().clusters.slice(0, count) }), error: null };
      return (await mountImport(scan)).screen.markup();
    };
    expect(await copy(1)).toContain('Your threads are in one workspace. Rename it if you like, then press Import.');
    const none = await copy(0);
    expect(none).toContain('Press Import to go on.');
    expect(none).not.toContain('Rename');
  });

  describe('with the machines the threads came from', () => {
    const laptop = { id: 'env-A', name: 'Laptop', thisDevice: true, threads: 12, state: 'read' } as const;
    const studio = { id: 'env-B', name: 'Studio', thisDevice: false, threads: 3, state: 'read' } as const;
    const scanned = (patch: Parameters<typeof scanResult>[0]): ScanState => ({ status: 'ready', result: scanResult(patch), error: null });
    const lines = (html: string) => [...html.matchAll(/data-onb-origin="[^"]*".*?<\/li>/g)].map((m) => m[0].replace(/<[^>]*>/g, ' ').replace(/^.*?>/, '').replace(/\s+/g, ' ').trim());

    it('lists none for one machine whose threads are here', async () => {
      expect((await mountImport(scanned({ machines: [laptop] }))).screen.markup()).not.toContain('onb-origin');
      expect((await mountImport(scanned({ source: 'synthetic', machines: [] }))).screen.markup()).not.toContain('onb-origin');
    });

    it('names each one with its threads, and one that sent none with the reason', async () => {
      const { screen } = await mountImport(scanned({ machines: [laptop, studio, { ...studio, id: 'env-C', name: 'Attic', threads: 0, state: 'sending' }] }));
      const html = screen.markup();
      expect(lines(html)).toEqual(['Laptop This device 12 threads', 'Studio 3 threads', 'Attic Still sending its threads']);
      // The threads that are here are not held back for the one that is on its way.
      expect(html).toContain('You opened');
      expect(html).toContain('Payments API');
      expect(byAttr(screen.view(), 'data-onb-import')['aria-busy']).toBe(false);
      const away = (await mountImport(scanned({ machines: [laptop, { ...studio, threads: 0, state: 'off' }] }))).screen.markup();
      expect(lines(away)).toEqual(['Laptop This device 12 threads', 'Studio Turned off']);
      expect(away).toContain('Turn on Studio in Settings, Connections, to bring in its threads.');
    });

    it('shows the line of the only machine while its threads are on their way, in place of numbers', async () => {
      const { screen } = await mountImport(scanned({ connecting: true, clusters: [], machines: [{ ...laptop, threads: 0, state: 'sending' }] }));
      const html = screen.markup();
      expect(lines(html)).toEqual(['Laptop This device Still sending its threads']);
      expect(html).toContain('onb-skeleton');
      expect(html).not.toContain('You opened');
    });

    it('still says why when no thread came within a minute, and lists none after a read that failed', async () => {
      const machines = [{ ...laptop, threads: 0, state: 'sending' as const }, { ...studio, threads: 0, state: 'offline' as const }];
      const over: ScanState = { status: 'error', result: scanResult({ connecting: true, clusters: [], machines }), error: 'late', waited: true };
      const html = (await mountImport(over)).screen.markup();
      expect(html).toContain('late');
      expect(lines(html)).toEqual(['Laptop This device Threads not here yet', 'Studio Offline']);
      expect(html).toContain('You can go on. The threads of Laptop come in by themselves.');
      expect(html).toContain('The threads of Studio come in once it is back online.');
      expect(html).not.toContain('onb-skeleton');
      const failed = (await mountImport({ ...over, waited: undefined, stale: true })).screen.markup();
      expect(failed).not.toContain('onb-origin');
    });

    it('shows no number of buried asks that nobody counted', async () => {
      const row = (label: string) => ({ id: machineClusterId(`ws:${label}`), label, suggestedLabel: label, threadCount: 3, buriedAskCount: 0, projectCount: 0, mergedFrom: [] });
      const totals = { ...scanResult().totals, buriedAsks: null };
      const html = (await mountImport(scanned({ totals, machines: [laptop, studio], clusters: [row('Laptop'), row('Studio')] }))).screen.markup();
      expect(html).not.toMatch(/buried/i);
      expect(html).toContain('Each machine is a workspace of its own. Rename or merge them if you like, then press Import.');
      // Two of three machines share a workspace, so the sentence would be wrong.
      const attic = { ...studio, id: 'env-C', name: 'Attic' };
      const shared = (await mountImport(scanned({ totals, machines: [laptop, studio, attic], clusters: [row('Laptop'), row('Studio')] }))).screen.markup();
      expect(shared).toContain('Your threads are grouped by workspace.');
      expect((await mountImport(scanned({ totals: { ...totals, buriedAsks: 0 } }))).screen.markup()).toContain('Buried asks');
    });
  });

  it('renames a workspace inline, and Escape cancels without leaving setup', async () => {
    const { screen, box } = await mountImport();
    await click(byAttr(screen.view(), 'data-onb-rename', 'ws:payments-api'));
    const input = byAttr(screen.view(), 'data-onb-rename-input', true);
    expect(input.value).toBe('Payments API');
    await type(input, '  Payments   Core ');
    expect(await key(byAttr(screen.view(), 'data-onb-rename-input', true), 'Enter')).toMatchObject({ prevented: true });
    expect(box.prefs.workspaceOverrides).toEqual([{ clusterId: 'ws:payments-api', label: 'Payments Core' }]);
    expect(screen.markup()).toContain('Payments Core');

    await click(byAttr(screen.view(), 'data-onb-rename', 'ws:mobile-checkout'));
    await type(byAttr(screen.view(), 'data-onb-rename-input', true), 'Nope');
    expect(await key(byAttr(screen.view(), 'data-onb-rename-input', true), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(box.prefs.workspaceOverrides).toHaveLength(1);
    expect(hasAttr(screen.view(), 'data-onb-rename-input')).toBe(false);
  });

  it('merges one workspace into another and splits it back', async () => {
    const { screen, box } = await mountImport();
    await click(byAttr(screen.view(), 'data-onb-merge', 'ws:design-system'));
    await click(byAttr(screen.view(), 'data-onb-merge-into', 'ws:design-system>ws:payments-api'));
    expect(box.prefs.workspaceOverrides).toEqual([{ clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' }]);
    expect(hasAttr(screen.view(), 'data-onb-cluster', 'ws:design-system')).toBe(false);
    expect(screen.markup()).toContain('10 threads');
    await click(byAttr(screen.view(), 'data-onb-split', 'ws:payments-api'));
    expect(box.prefs.workspaceOverrides).toEqual([]);
    expect(hasAttr(screen.view(), 'data-onb-cluster', 'ws:design-system')).toBe(true);
  });

  it('saves machine choices from before the upgrade under the machines\' own IDs, and lets a split stick', async () => {
    const lab = machineClusterId('ws:lab');
    const build = machineClusterId('ws:build');
    const row = (id: string, label: string, threadCount: number) =>
      ({ id, label, suggestedLabel: label, threadCount, buriedAskCount: 0, projectCount: 0, mergedFrom: [] });
    // Saved at f656823 by a scan without the history reader, under the machines' plain IDs.
    const saved = [{ clusterId: 'ws:build', mergeInto: 'ws:lab' }, { clusterId: 'ws:lab', label: 'Old' }];
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), workspaceOverrides: saved });
    const scan: ScanState = { status: 'ready', result: scanResult({ clusters: [row(lab, 'Lab', 2), row(build, 'Build', 1)] }), error: null };
    const screen = await mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return ImportPreviewStep({ scan, prefs, onPrefsChange, onRescan, touch: false, onContinue, onBack: vi.fn() });
    });
    // Read once with the machines there, the choices are saved under the machines' own IDs.
    expect(box.prefs.workspaceOverrides).toEqual([{ clusterId: build, mergeInto: lab }, { clusterId: lab, label: 'Old' }]);
    expect(screen.markup()).toContain('Old');
    expect(hasAttr(screen.view(), 'data-onb-cluster', build)).toBe(false);
    await click(byAttr(screen.view(), 'data-onb-split', lab));
    expect(box.prefs.workspaceOverrides).toEqual([{ clusterId: lab, label: 'Old' }]);
    expect(hasAttr(screen.view(), 'data-onb-cluster', build)).toBe(true);
  });

  it.each([
    ['a machine is still sending its threads', { connecting: true }],
    // Its projects are only left out, so the plain ID may be one of theirs.
    ['this device is turned off', { machines: [{ id: 'env-A', name: 'Laptop', thisDevice: true, threads: 0, state: 'off' as const }] }],
  ])('saves nothing for old machine choices while %s', async (_label, part) => {
    const lab = machineClusterId('ws:lab');
    const saved = [{ clusterId: 'ws:lab', label: 'Old' }];
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), workspaceOverrides: saved });
    const cluster = { id: lab, label: 'Lab', suggestedLabel: 'Lab', threadCount: 2, buriedAskCount: 0, projectCount: 0, mergedFrom: [] };
    const scan: ScanState = { status: 'ready', result: scanResult({ clusters: [cluster], ...part }), error: null };
    await mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return ImportPreviewStep({ scan, prefs, onPrefsChange, onRescan, touch: false, onContinue, onBack: vi.fn() });
    });
    expect(box.changes.some((patch) => patch.workspaceOverrides)).toBe(false);
    expect(box.prefs.workspaceOverrides).toEqual(saved);
  });

  it('shows an old machine choice on the machine but saves nothing while projects are in the scan', async () => {
    const lab = machineClusterId('ws:lab');
    // The project named like the machine may be quiet this time: the plain ID could be its, so nothing is saved.
    const saved = [{ clusterId: 'ws:lab', label: 'Old' }];
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), workspaceOverrides: saved });
    const row = (id: string, label: string) => ({ id, label, suggestedLabel: label, threadCount: 2, buriedAskCount: 0, projectCount: 1, mergedFrom: [] });
    const scan: ScanState = { status: 'ready', result: scanResult({ clusters: [row('ws:alpha', 'Alpha'), row(lab, 'Lab')] }), error: null };
    const screen = await mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return ImportPreviewStep({ scan, prefs, onPrefsChange, onRescan, touch: false, onContinue, onBack: vi.fn() });
    });
    expect(screen.markup()).toContain('Old');
    expect(box.changes.some((patch) => patch.workspaceOverrides)).toBe(false);
    // An edit saves what the user saw, under the machine's own ID.
    await click(byAttr(screen.view(), 'data-onb-merge', lab));
    await click(byAttr(screen.view(), 'data-onb-merge-into', `${lab}>ws:alpha`));
    expect(box.prefs.workspaceOverrides).toEqual([{ clusterId: lab, label: 'Old', mergeInto: 'ws:alpha' }]);
  });

  it('closes the merge menu with Escape before setup sees the key', async () => {
    const { screen } = await mountImport();
    await click(byAttr(screen.view(), 'data-onb-merge', 'ws:design-system'));
    const menu = findAll(screen.view(), (el) => el.props.role === 'menu')[0].props;
    expect(await key(menu, 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(findAll(screen.view(), (el) => el.props.role === 'menu')).toHaveLength(0);
  });

  it('says there is nothing to import when it can only show the sample', async () => {
    const sample = scanResult({ source: 'synthetic', t3Connected: false });
    const { screen } = await mountImport({ status: 'ready', result: sample, error: null });
    const html = screen.markup();
    expect(html).toContain('Nothing to import yet');
    expect(html).not.toContain('asks were buried');
    expect(html).toMatch(/data-onb-continue[^>]*>Continue/);
    expect(html).not.toMatch(/data-onb-continue[^>]*>Import/);
  });

  it('shows loading, a failed scan with retry, and a sample', async () => {
    const loading = await mountImport({ ...idleScan, status: 'loading' });
    expect(loading.screen.markup()).toContain('onb-skeleton');
    expect(loading.screen.markup()).toContain('Reading your T3 threads. Nothing is changed.');

    const failed = await mountImport({ status: 'error', result: null, error: 'T3 did not answer' });
    expect(failed.screen.markup()).toContain('T3 did not answer');
    await click(byAttr(failed.screen.view(), 'data-onb-retry', true));
    expect(onRescan).toHaveBeenCalled();
    await click(byAttr(failed.screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalled();

    const synthetic = await mountImport({ status: 'ready', result: scanResult({ source: 'synthetic' }), error: null });
    expect(synthetic.screen.markup()).toContain('data-onb-sample');
    expect(synthetic.screen.markup()).toContain('Below is a sample of what it would find.');
  });
});

describe('screen 4: the plan for tidying', () => {
  const onCheckAgain = vi.fn();
  const onContinue = vi.fn();
  const scanned = (patch: Parameters<typeof scanResult>[0] = {}): ScanState => ({ status: 'ready', result: scanResult(patch), error: null });
  const plans = (patch: Partial<ReturnType<typeof scanResult>['maintenance']> = {}) => scanned({ maintenance: { ...scanResult().maintenance, ...patch } });

  /** The step with the flow's own state behind it. */
  async function mountTidying(patch: Partial<FlowState> = {}, touch = false) {
    const box: { flow: FlowState } = { flow: { ...initialFlowState(defaultOnboardingPreferences(), 4), scan: scanned(), ...patch } };
    const screen = await mount(() => {
      const [flow, setFlow] = useState(box.flow);
      box.flow = flow;
      return TidyingStep({
        flow, touch, onCheckAgain, onContinue, onBack: vi.fn(),
        onPick: (pick) => setFlow((current) => flowReducer(current, { type: 'pick', pick })),
      });
    });
    return { screen, box };
  }
  const button = (screen: Mounted) => byAttr(screen.view(), 'data-onb-continue', true);
  const foot = (screen: Mounted) => byAttr(screen.view(), 'data-onb-tidy-foot')['data-onb-tidy-foot'];

  beforeEach(() => {
    onCheckAgain.mockReset();
    onContinue.mockReset();
  });

  it('asks in one short sentence, with nothing picked and the button off', async () => {
    const { screen, box } = await mountTidying();
    const html = screen.markup();
    expect(html).toContain(TIDYING_ASK);
    expect(html).toContain('Pick a plan first');
    expect(button(screen).disabled).toBe(true);
    expect(html).not.toContain('aria-checked="true"');
    expect(box.flow.pick).toBeNull();
    expect(foot(screen)).toBe('off');
    // The cards answer to the sentence that asks.
    expect(byAttr(screen.view(), 'data-onb-tidy-ask').id).toBe(byType(screen.view(), PlanCards).labelledBy);
    // There is no way to choose the fixed rules alone, nor to put it off while a plan is there.
    expect(html).not.toMatch(/rules only|Pick a plan later/i);
  });

  it('names the picked plan on the button, with what tidying sends said once above it', async () => {
    const { screen, box } = await mountTidying();
    await call(byType(screen.view(), PlanCards).onPick, claudePick);
    expect(box.flow.pick).toEqual(claudePick);
    expect(button(screen).disabled).toBe(false);
    expect(foot(screen)).toBe('agree');
    const html = screen.markup();
    expect(html).toContain('Tidy with Claude');
    const said = html.split(TIDYING_DISCLOSURE.replace(/'/g, '&#x27;'));
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/class="onb-float-foot"[^>]* data-stacked/);
    expect(said[1]).toContain('data-onb-continue');
    // Picking a card agrees to nothing: only the button does.
    expect(box.flow.prefs).toMatchObject({ maintenanceModel: null, maintenanceConsent: null });
    await click(button(screen));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('marks the plan in use without picking it', async () => {
    const { screen } = await mountTidying({ scan: plans({ inUse: codexPick }) });
    expect(screen.markup()).toContain('In use now');
    expect(button(screen).disabled).toBe(true);
  });

  it('keeps the button off while the plans are read, and reads them again when asked', async () => {
    const { screen } = await mountTidying({ scan: { ...idleScan, status: 'loading' }, pick: codexPick });
    expect(screen.markup()).toContain('Reading your plans');
    expect(button(screen).disabled).toBe(true);
    await click(byAttr(screen.view(), 'data-onb-check-again', true));
    expect(onCheckAgain).not.toHaveBeenCalled();
    const listed = await mountTidying();
    await click(byAttr(listed.screen.view(), 'data-onb-check-again', true));
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
  });

  it('is no dead end without a plan: it says what to do, and the person can go on', async () => {
    const { screen } = await mountTidying({ scan: plans({ candidates: [] }) });
    const html = screen.markup();
    expect(screen.markup()).toContain('data-no-plan="none"');
    expect(html).toContain('No plan to pick yet');
    expect(html).toContain('Add one or turn one on there, then press Check again.');
    expect(html).toContain('asks you in Needs You as soon as there is a plan.');
    expect(html).toContain('Pick a plan later');
    expect(html).not.toContain(TIDYING_DISCLOSURE.slice(0, 20));
    // Its own sentence is short, and stands beside the button.
    expect(html).not.toContain('data-stacked');
    expect(html).not.toContain('role="radiogroup"');
    await click(byAttr(screen.view(), 'data-onb-check-again', true));
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    await click(button(screen));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('says why the plans could not be read, in the server\'s words when it gave some', async () => {
    const { screen } = await mountTidying({ scan: { status: 'error', result: null, error: 'down' } });
    expect(screen.markup()).toContain('Your plans could not be read');
    expect(screen.markup()).toContain('The list did not arrive. Press Check again in a moment.');
    expect(screen.markup()).toContain('Pick a plan later');
    // Nothing was read, so nothing is known about a plan tidying may run on already.
    expect(byAttr(screen.view(), 'data-onb-tidy-foot').children).toBe(`You can go on. If tidying has no plan yet, ${BRAND.name} asks you in Needs You.`);
    const told = await mountTidying({ scan: plans({ candidates: [], notes: ['T3 did not send its list of plans.'] }) });
    expect(told.screen.markup()).toContain('T3 did not send its list of plans.');
    expect(told.screen.markup()).toContain('data-no-plan="unread"');
  });

  it('keeps a plan agreed to before while the list cannot be read', async () => {
    const prefs = { ...defaultOnboardingPreferences(), maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } };
    const { screen } = await mountTidying({ prefs, pick: codexPick, scan: { status: 'error', result: null, error: 'down' } });
    expect(foot(screen)).toBe('keep');
    expect(screen.markup()).toContain('The plan you picked before stays.');
    expect(screen.markup()).toMatch(/data-onb-continue[^>]*><span class="onb-btn-label">Continue</);
  });

  it('says when another window picked a plan, and what the button does about it', async () => {
    const same = await mountTidying({ pick: claudePick, elsewhere: { plan: 'claude-side' } });
    expect(same.screen.markup()).toContain('You picked Claude in another window. Keep it with the button below, or pick another plan.');
    const other = await mountTidying({ pick: codexPick, elsewhere: { plan: 'claude-side' } });
    expect(other.screen.markup()).toContain('You picked Claude in another window. Press the button below to use Codex instead.');
    const without = await mountTidying({ pick: codexPick, elsewhere: { plan: null } });
    expect(without.screen.markup()).toContain('You went on without a plan in another window. Press the button below to use Codex.');
    expect((await mountTidying({ elsewhere: { plan: null } })).screen.markup()).toContain('You went on without a plan in another window. Pick one here to use it.');
    // Picked with a model this list no longer has: the button is off, so it is not said to keep the plan.
    const retired = await mountTidying({ pick: { ...claudePick, model: 'retired-model' }, elsewhere: { plan: 'claude-side' } });
    expect(retired.screen.markup()).toContain('You picked Claude in another window. Pick a plan here to go on.');
  });

  it('says so too when the plan another window picked is not on this window\'s list, or there is no list', async () => {
    const theirs = { providerInstanceId: 'new-plan', model: 'small', effort: null };
    const prefs = { ...defaultOnboardingPreferences(), maintenanceModel: theirs, maintenanceConsent: { plan: theirs, profile: 'env-A' } };
    const flow = { prefs, pick: theirs, elsewhere: { plan: 'new-plan' } };
    const unknown = await mountTidying(flow);
    expect(unknown.screen.markup()).toContain('You picked another plan in another window. Press Check again to see it here.');
    expect(button(unknown.screen).disabled).toBe(true);
    const unread = await mountTidying({ ...flow, scan: { status: 'error', result: null, error: 'down' } });
    expect(unread.screen.markup()).toContain('You picked another plan in another window. Continue keeps it.');
    expect(foot(unread.screen)).toBe('keep');
    const loading = await mountTidying({ ...flow, scan: { ...idleScan, status: 'loading' } });
    expect(byAttr(loading.screen.view(), 'data-onb-picked-elsewhere').children).toBe('You picked another plan in another window.');
  });

  it('says above the cards when T3 did not send the list just now, and keeps an agreed plan it lacks', async () => {
    const note = 'T3 did not answer, so this list may be out of date. Press Check again in a moment.';
    const scan = plans({ candidates: scanResult().maintenance.candidates.slice(1), notes: [note] });
    const { screen } = await mountTidying({ scan });
    expect(byAttr(screen.view(), 'data-onb-list-note').children).toBe(note);
    expect(screen.markup()).toContain('role="radiogroup"');
    expect(button(screen).disabled).toBe(true);
    const prefs = { ...defaultOnboardingPreferences(), maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } };
    const agreed = await mountTidying({ scan, prefs, pick: codexPick });
    expect(agreed.screen.markup()).toMatch(/data-onb-continue[^>]*><span class="onb-btn-label">Continue</);
    expect(agreed.screen.markup()).toContain('The plan you picked before stays.');
    // A card picked here is agreed to with what tidying sends beside the button, as always.
    await call(byType(agreed.screen.view(), PlanCards).onPick, claudePick);
    expect(foot(agreed.screen)).toBe('agree');
    expect(agreed.screen.markup()).toContain('Tidy with Claude');
    expect(hasAttr((await mountTidying()).screen.view(), 'data-onb-list-note')).toBe(false);
  });

  it('says that tidying stays on the plan it uses now, where it has one, rather than that it will ask', async () => {
    const { screen } = await mountTidying({ scan: plans({ candidates: [], inUse: codexPick, notes: ['T3 did not send its list of plans.'] }) });
    expect(foot(screen)).toBe('later');
    expect(screen.markup()).toContain('You can go on. Tidying stays on the plan it uses now.');
    expect(screen.markup()).not.toContain('asks you in Needs You');
  });

  it('shows no key cap on a touch screen or while the button is off', async () => {
    expect((await mountTidying({ pick: codexPick })).screen.markup()).toContain('onb-cap');
    expect((await mountTidying()).screen.markup()).not.toContain('onb-cap');
    expect((await mountTidying({ pick: codexPick }, true)).screen.markup()).not.toContain('onb-cap');
  });
});

describe('screen 5: connectors', () => {
  const service = (patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
    id: 'linear', name: 'Linear', blurb: 'Issues assigned to you and due', sendPolicy: 'read_only',
    status: 'disconnected', authMode: null, accountLabel: null, methods: ['api_key'],
    apiKey: { fields: [{ id: 'apiKey', label: 'Personal API key', secret: true, placeholder: 'lin_api_…' }], helpUrl: 'https://linear.app/settings/account/security', helpText: 'Make a key.' },
    ghLogin: null, usedBy: [], intake: null, ...patch,
  });
  const github = (patch: Partial<ConnectorSetupService> = {}) =>
    service({ id: 'github', name: 'GitHub', methods: ['gh_cli', 'api_key'], ghLogin: 'dana-reyes', ...patch });
  const setupOf = (services: ConnectorSetupService[], patch: Partial<ConnectorSetupResponse> = {}): ConnectorSetupResponse => ({
    services, scanAllowed: true, scanDue: false, computer: { name: 'Studio', mac: true },
    lastCheck: { checkedAt: 'now', sources: [{ source: 'gh_cli', label: 'GitHub CLI', state: 'found', summary: 'Signed in as dana-reyes' }] },
    ...patch,
  });

  async function mountConnectors(services: ConnectorSetupService[], patch: Partial<ConnectorSetupResponse> = {}, mode: OnboardingMode = 'first-run') {
    const scanned = setupOf([github(), ...services.filter((s) => s.id !== 'github')]);
    const api: ToolsApi = {
      getSetup: vi.fn(async () => setupOf(services, patch)), runMachineCheck: vi.fn(async () => scanned),
      connect: vi.fn(), revoke: vi.fn(), probe: vi.fn(), startOAuth: vi.fn(),
    };
    const onContinue = vi.fn();
    const screen = await mount(() => ConnectorsStep({ mode, touch: false, onContinue, onBack: vi.fn(), api }));
    await settle();
    const slot = () => byType(screen.view(), ToolList).slot as { before: string | null; node: ReactNode };
    const whatsapp = () => byType(slot().node, WhatsAppSetupRow);
    return { screen, onContinue, api, slot, whatsapp };
  }

  it('asks before it scans, and then tells one story on both sides', async () => {
    const { screen, api } = await mountConnectors([service(), service({ id: 'github', name: 'GitHub' })], { scanAllowed: false, lastCheck: null });
    expect(api.runMachineCheck).not.toHaveBeenCalled();
    expect(screen.markup()).toContain('Find my tools');
    await call((byType(screen.view(), ToolScan).tools as Tools).scan);
    expect(api.runMachineCheck).toHaveBeenCalledTimes(1);
    const html = screen.markup();
    // On the left by name, and on the right with the button that uses what was found.
    expect(html).toContain('data-onb-found="github"');
    expect(html).toContain('Signed in to GitHub as dana-reyes');
    expect(html).toContain('Use this sign-in');
    expect(html).toContain('Pull requests, issues and email that need you show up next to your agents&#x27; asks.');
    expect(html).toContain('Connect any of these now or later in Settings.');
    // Nothing on this screen speaks of what T3 let Dusk read.
    expect(html).not.toContain('T3');
  });

  it('names the computer Dusk runs on when the page is open somewhere else', async () => {
    const found = [github()];
    expect((await mountConnectors(found)).screen.markup()).toContain('Found on Studio');
    win.location = { ...win.location, hostname: '127.0.0.1' } as typeof win.location;
    expect((await mountConnectors(found)).screen.markup()).toContain('Found on this Mac');
  });

  it('counts the connected tools, WhatsApp with them', async () => {
    const { screen, whatsapp } = await mountConnectors([github({ status: 'connected', authMode: 'gh_cli', accountLabel: 'dana-reyes' }), service()]);
    expect(screen.markup()).toContain('1 connected');
    expect(screen.markup()).not.toContain('Connect any of these now or later in Settings.');
    await call(whatsapp().onConnectedChange, true, false);
    expect(screen.markup()).toContain('2 connected');
  });

  it('gives WhatsApp its place: after Slack, or on top when it was connected before', async () => {
    const places = (['github', 'slack', 'missive'] as const).map((id) => ({ id, state: id === 'github' ? ('connected' as const) : ('not_connected' as const) }));
    expect(whatsappPlace(places, false)).toBe('missive');
    expect(whatsappPlace(places, true)).toBe('github');
    // Missive is connected and stands on top, so WhatsApp ends the list.
    expect(whatsappPlace([{ id: 'missive', state: 'connected' }, { id: 'slack', state: 'not_connected' }], false)).toBeNull();
    const { slot, whatsapp } = await mountConnectors([service({ id: 'slack', name: 'Slack' }), service({ id: 'missive', name: 'Missive' })]);
    // Connected in this row now: it stays where it stands.
    await call(whatsapp().onConnectedChange, true, false);
    expect(slot().before).toBe('missive');
    await call(whatsapp().onConnectedChange, true, true);
    expect(slot().before).toBe('slack');
  });

  it('connects nothing in a replay of setup, and says where to do it', async () => {
    const { screen, api, whatsapp } = await mountConnectors([github()], {}, 'preview');
    await call((byType(screen.view(), ToolList).tools as Tools).connect, github(), { method: 'gh_cli' });
    expect(api.connect).not.toHaveBeenCalled();
    expect(screen.markup()).toContain(PREVIEW_TEXT);
    expect(whatsapp().previewText).toBe(PREVIEW_TEXT);
  });

  it('continues with nothing connected, also while the scan runs', async () => {
    const { screen, onContinue } = await mountConnectors([service()], { scanDue: true, lastCheck: null });
    await click(byAttr(screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});

describe('screen 6: alerts, quiet hours and mobile', () => {
  function mountAlerts(extra: Partial<Parameters<typeof QuietHoursMobileStep>[0]> = {}) {
    const { box, usePrefs } = withPrefs(defaultOnboardingPreferences());
    const onFinish = vi.fn();
    return mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return QuietHoursMobileStep({
        prefs,
        timeZone: 'Asia/Karachi',
        onPrefsChange,
        touch: false,
        finishing: false,
        finishError: null,
        phoneAddress: null,
        onFinish,
        onBack: vi.fn(),
        ...extra,
      });
    }).then((screen) => ({ screen, box, onFinish }));
  }

  it('keeps routine agent turns muted and toggles the Tier-1 alerts', async () => {
    const { screen, box } = await mountAlerts();
    expect(screen.markup()).toContain('Routine agent turns · Muted');
    expect(byAttr(screen.view(), 'data-onb-routine-muted', true).onClick).toBeUndefined();
    await click(byAttr(screen.view(), 'data-onb-alert', 'humanBlockingAsks'));
    await click(byAttr(screen.view(), 'data-onb-alert', 'urgentFailures'));
    expect(box.prefs.alerts).toEqual({ humanBlockingAsks: false, urgentFailures: false, routineAgentTurnsMuted: true });
  });

  it('sets quiet hours in the browser zone and ignores half-typed times', async () => {
    const { screen, box } = await mountAlerts();
    await type(byAttr(screen.view(), 'data-onb-quiet-start', true), '21:30');
    expect(box.prefs.quietHours).toEqual({ enabled: true, start: '21:30', end: '08:00', timezone: 'Asia/Karachi' });
    await type(byAttr(screen.view(), 'data-onb-quiet-end', true), '7:');
    expect(box.prefs.quietHours.end).toBe('08:00');
    await click(byAttr(screen.view(), 'data-onb-quiet-toggle', true));
    expect(box.prefs.quietHours.enabled).toBe(false);
    expect(byAttr(screen.view(), 'data-onb-quiet-start', true).disabled).toBe(true);
    expect(screen.markup()).toContain('Alerts can arrive at any hour.');
  });

  it('opens the app, and shows saving and errors', async () => {
    const { screen, onFinish } = await mountAlerts();
    await click(byAttr(screen.view(), 'data-onb-finish', true));
    expect(onFinish).toHaveBeenCalled();
    const saving = await mountAlerts({ finishing: true, finishError: 'Setup was not saved. Try again.' });
    expect(byAttr(saving.screen.view(), 'data-onb-finish', true).disabled).toBe(true);
    expect(saving.screen.markup()).toContain('Setup was not saved. Try again.');
  });

  it('offers what exists: this Dusk in the phone browser, on the Home Screen', async () => {
    const { screen } = await mountAlerts({ phoneAddress: 'https://studio.example.ts.net' });
    const text = screen.markup().replace(/<[^>]+>/g, ' ');
    expect(text).toContain('https://studio.example.ts.net');
    expect(text).toContain('with Tailscale on and signed in as you');
    expect(text).toContain('Add to Home Screen');
    expect(text).toContain('turn on alerts in Settings');
    expect(text).not.toMatch(/App Store|TestFlight|code|pair|Approve|Snooze/i);
    expect(http).not.toHaveBeenCalled();
  });

  it('promises no alerts over an address where a browser allows none', async () => {
    const { screen } = await mountAlerts({ phoneAddress: 'http://192.168.1.20:8470' });
    expect(screen.markup()).toContain('Add to Home Screen');
    expect(screen.markup()).toContain('only over an address that starts with https');
    expect(screen.markup()).not.toContain('Tailscale');
    expect(screen.markup()).not.toContain('turn on alerts');
  });

  it('says what is missing when no address reaches a phone', async () => {
    const { screen } = await mountAlerts();
    expect(screen.markup()).toContain('Your phone needs an address that reaches this computer');
    expect(screen.markup()).not.toContain('Add to Home Screen');
    // The heading the sentence sends people to.
    expect(readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8')).toMatch(/^#+ Access from another machine$/m);
  });
});

describe('screen 2: connect T3', () => {
  function mountConnect(extra: Partial<Parameters<typeof ConnectT3Step>[0]> = {}) {
    return mount(() =>
      ConnectT3Step({
        mode: 'first-run',
        environment: { localT3Detected: true, hostLabel: 'build-host' },
        touch: false,
        onContinue: vi.fn(),
        onBack: vi.fn(),
        ...extra,
      })
    );
  }

  it('finds the local T3 and draws it on the map', async () => {
    const screen = await mountConnect();
    const html = screen.markup();
    expect(html).toContain('build-host');
    // Found is not live, and until this device is paired the card says so.
    expect(html).toContain('Not paired yet');
    expect(html).not.toContain('0 live');
    expect(html).toContain('Press Scan T3 to pair this machine');
    expect(html).toContain(CONNECT_COPY);
    expect(byAttr(screen.view(), 'data-onb-continue', true)['data-onb-continue-kind']).toBe('scan');
    expect(html).toContain('Scan T3');
    expect(html).not.toContain('Build server');
    expect(hasAttr(screen.view(), 'data-onb-no-local')).toBe(false);
    // Another machine paired and live: the pill counts it, while this device is still unpaired.
    const remote = await mountConnect({
      environments: [{ id: 'env-remote', label: 'Remote', detail: 'Tailscale', routes: ['tailscale'], activeRoute: 'tailscale', online: true }],
    });
    expect(remote.markup()).toContain('1 live');
    expect(remote.markup()).not.toContain('Not paired yet');
    const touch = await mountConnect({ touch: true });
    expect(touch.markup()).toContain('Tap Scan T3 to pair this machine');
  });

  it('says plainly to install T3 or open it once, and the button goes on without pairing', async () => {
    const onRetryConnect = vi.fn();
    const missing = await mountConnect({ environment: { localT3Detected: false, hostLabel: 'x', t3: 'not_installed' }, onRetryConnect });
    expect(hasAttr(missing.view(), 'data-onb-no-local', 'not_installed')).toBe(true);
    expect(missing.markup()).toContain(T3_SETUP_GUIDANCE.not_installed);
    expect(missing.markup()).toContain('Continue without pairing');
    expect(missing.markup()).toContain('You can pair this machine later in Settings, Connections.');
    expect(byAttr(missing.view(), 'data-onb-continue', true)['data-onb-continue-kind']).toBe('skip');
    await click(byAttr(missing.view(), 'data-onb-local-retry', true));
    expect(onRetryConnect).toHaveBeenCalledTimes(1);
    // Installed but never opened: the command is there, its data folder is not.
    const unopened = await mountConnect({ environment: { localT3Detected: true, hostLabel: 'x', t3: 'not_opened' } });
    expect(unopened.markup()).toContain(T3_SETUP_GUIDANCE.not_opened);
    expect(unopened.markup()).toContain('Continue without pairing');
    // An older server says only whether it found T3.
    const older = await mountConnect({ environment: { localT3Detected: false, hostLabel: 'x' } });
    expect(older.markup()).toContain(T3_SETUP_GUIDANCE.not_installed);
    // A replay keeps the sample note: it pairs nothing.
    const replay = await mountConnect({ mode: 'preview', environment: { localT3Detected: false, hostLabel: 'x' } });
    expect(hasAttr(replay.view(), 'data-onb-no-local', true)).toBe(true);
    expect(replay.markup()).not.toContain('Continue without pairing');
  });

  it('switches routes and machines in the list in a replay', async () => {
    const onEnvironmentsChange = vi.fn();
    const screen = await mountConnect({ mode: 'preview', onEnvironmentsChange });
    expect(screen.markup()).toContain('2 live');
    // One list: the old map and its hub are gone, and the samples sit in the machine list with their routes.
    expect(hasAttr(screen.view(), 'data-onb-map')).toBe(true);
    expect(screen.markup()).not.toContain('onb-hub');
    expect(screen.markup()).toMatch(/data-onb-route="sample-build:tailscale" aria-pressed="true"/);
    const list = byType(screen.view(), T3SetupMap);
    expect(list.readOnly).toBe(true);
    await call(list.onSelect, { routes: { 'sample-build': 'lan' }, excluded: ['sample-lab'] });
    expect(screen.markup()).toContain('1 live');
    expect(screen.markup()).toMatch(/data-onb-route="sample-build:lan" aria-pressed="true"/);
    expect(screen.markup()).toMatch(/data-onb-env="sample-lab" aria-pressed="false"/);
    expect(onEnvironmentsChange).toHaveBeenLastCalledWith({ routes: { 'sample-build': 'lan' }, excluded: ['sample-lab'] });
  });

  it('draws the choices its caller kept, and leaves keeping a change to the caller', async () => {
    const onEnvironmentsChange = vi.fn();
    const kept = { routes: {}, excluded: ['sample-lab'] };
    const screen = await mountConnect({ mode: 'preview', selection: kept, onEnvironmentsChange });
    expect(screen.markup()).toContain('1 live');
    expect(screen.markup()).toMatch(/data-onb-env="sample-lab" aria-pressed="false"/);
    await call(byType(screen.view(), T3SetupMap).onSelect, { routes: { 'sample-build': 'lan' }, excluded: ['sample-lab'] });
    expect(onEnvironmentsChange).toHaveBeenLastCalledWith({ routes: { 'sample-build': 'lan' }, excluded: ['sample-lab'] });
    // The caller has not passed the change back, so the list still shows what it holds.
    expect(screen.markup()).toMatch(/data-onb-route="sample-build:lan" aria-pressed="false"/);
  });

  it('shows the server\'s message when the T3 on this computer is another profile', async () => {
    const message = 'This data folder belongs to the T3 profile dev-laptop. The T3 on this computer is a different profile.';
    const refused = await mountConnect({ profileMessage: message });
    expect(hasAttr(refused.view(), 'data-onb-profile-mismatch')).toBe(true);
    expect(refused.markup()).toContain(message);
    const usual = await mountConnect({ profileMessage: null });
    expect(hasAttr(usual.view(), 'data-onb-profile-mismatch')).toBe(false);
  });

  it('offers direct pairing with no note about sign-in when this server has no T3 Connect client ID', async () => {
    const screen = await mountConnect({ connectAvailable: false });
    expect(hasAttr(screen.view(), 'data-onb-signin')).toBe(false);
    expect(screen.markup()).not.toContain('sign-in is off');
    expect(hasAttr(screen.view(), 'data-onb-connect-off')).toBe(false);
    expect(hasAttr(screen.view(), 'data-onb-pair-toggle', true)).toBe(true);
  });

  it('shows this device as Connections lists it, and how pairing it went', async () => {
    const paired = await mountConnect({ thisDevice: { name: 'build-host', status: 'online' } });
    expect(paired.markup()).toContain('Connected · build-host');
    expect(paired.markup()).toContain('1 live');
    const history = await mountConnect({
      environment: { localT3Detected: false, hostLabel: 'x' },
      thisDevice: { name: 'build-host', status: 'compatibility' },
    });
    expect(history.markup()).toContain('Local history · build-host');
    expect(hasAttr(history.view(), 'data-onb-no-local')).toBe(false);
    const connecting = await mountConnect({ localConnect: { status: 'connecting' } });
    expect(hasAttr(connecting.view(), 'data-onb-local-connect', 'connecting')).toBe(true);
    expect(byAttr(connecting.view(), 'data-onb-continue', true).disabled).toBe(true);
    const failed = await mountConnect({ localConnect: { status: 'failed', message: 'T3 did not answer.' } });
    expect(failed.markup()).toContain('<span>T3 did not answer.</span>');
    // After a failure the main button says what it does: it goes on without pairing.
    expect(failed.markup()).toContain('Continue without pairing');
    expect(failed.markup()).not.toContain('Scan T3 again');
    expect(byAttr(failed.view(), 'data-onb-continue', true)['data-onb-continue-kind']).toBe('skip');
    expect(byAttr(failed.view(), 'data-onb-continue', true).disabled).toBe(false);
    expect(hasAttr(failed.view(), 'data-onb-local-retry')).toBe(false);
    // With a way to pair again, the reason keeps its own line, and Try again sits below it.
    const onRetryConnect = vi.fn();
    const retry = await mountConnect({ localConnect: { status: 'failed', message: 'T3 did not answer.' }, onRetryConnect });
    const reason = /<p class="onb-status"[^>]*role="status"[^>]*>(.*?)<\/p>/.exec(retry.markup());
    expect(reason?.[1]).toContain('<span>T3 did not answer.</span>');
    expect(reason?.[1]).not.toContain('data-onb-local-retry');
    expect(retry.markup()).toMatch(/<\/p><button[^>]*data-onb-local-retry[^>]*>.*?Try again<\/button>/);
    expect(retry.markup()).not.toContain('to go on without this device');
    await click(byAttr(retry.view(), 'data-onb-local-retry', true));
    expect(onRetryConnect).toHaveBeenCalledTimes(1);
  });

  it('is honest about T3 Connect and direct pairing when this build lacks them', async () => {
    const screen = await mountConnect();
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    expect(screen.markup()).toContain('T3 Connect sign-in is not in this build yet.');
    await click(byAttr(screen.view(), 'data-onb-pair-toggle', true));
    await click(byAttr(screen.view(), 'data-onb-pair-submit', true));
    expect(screen.markup()).toContain('Paste a pairing link first.');
    await type(byAttr(screen.view(), 'data-onb-pair-input', true), 'abc');
    await click(byAttr(screen.view(), 'data-onb-pair-submit', true));
    expect(screen.markup()).toContain('Direct pairing is not in this build yet.');
    expect(http).not.toHaveBeenCalled();
  });

  it('hands sign-in and a pairing code to Connections when it is there', async () => {
    const onSignInT3Connect = vi.fn(async () => undefined);
    const onDirectPair = vi.fn(async () => 'Paired Build server.');
    const screen = await mountConnect({ onSignInT3Connect, onDirectPair });
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    expect(onSignInT3Connect).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.markup()).toContain('Signed in to T3 Connect.');
    await click(byAttr(screen.view(), 'data-onb-pair-toggle', true));
    await click(byAttr(screen.view(), 'data-onb-pair-kind', 'code'));
    await type(byAttr(screen.view(), 'data-onb-pair-input', true), ' K7Q2-9XPA ');
    // A code needs the machine's address beside it.
    expect(await key(byAttr(screen.view(), 'data-onb-pair-input', true), 'Enter')).toMatchObject({ prevented: true });
    expect(onDirectPair).not.toHaveBeenCalled();
    expect(screen.markup()).toContain('Enter the machine&#x27;s address first.');
    // The example address is an https one, the scheme a machine across the network should use.
    expect(byAttr(screen.view(), 'data-onb-pair-url', true).placeholder).toBe('Machine address, such as https://192.168.1.20:3773');
    await type(byAttr(screen.view(), 'data-onb-pair-url', true), ' http://192.168.1.20:3773 ');
    expect(await key(byAttr(screen.view(), 'data-onb-pair-input', true), 'Enter')).toMatchObject({ prevented: true });
    expect(onDirectPair).toHaveBeenCalledWith({ kind: 'code', value: 'K7Q2-9XPA', url: 'http://192.168.1.20:3773' });
    expect(screen.markup()).toContain('Paired Build server.');
    // Escape closes the pairing panel, not setup.
    expect(await key(byAttr(screen.view(), 'data-onb-pair-input', true), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(hasAttr(screen.view(), 'data-onb-pair-input')).toBe(false);
  });
});

describe('screen 2: T3 Connect sign-in', () => {
  function mountConnect(extra: Partial<Parameters<typeof ConnectT3Step>[0]> = {}) {
    return mount(() =>
      ConnectT3Step({
        mode: 'first-run',
        environment: { localT3Detected: true, hostLabel: 'build-host' },
        touch: false,
        onContinue: vi.fn(),
        onBack: vi.fn(),
        ...extra,
      })
    );
  }

  it('shows the sign-in code and link while it waits, then what it paired', async () => {
    let finish: (message: string) => void = () => undefined;
    const onSignInT3Connect = vi.fn(
      (session: { onPrompt: (p: { userCode: string; verificationUrl: string }) => void }) =>
        new Promise<string>((resolve) => {
          session.onPrompt({ userCode: 'WDJB-MJHT', verificationUrl: 'https://connect.example/device' });
          finish = resolve;
        })
    );
    const screen = await mountConnect({ onSignInT3Connect });
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    expect(screen.markup()).toContain('WDJB-MJHT');
    expect(screen.markup()).toContain('href="https://connect.example/device"');
    expect(byAttr(screen.view(), 'data-onb-signin', true).disabled).toBe(true);
    await call(() => finish('Paired Build server.'));
    await settle();
    expect(screen.markup()).not.toContain('WDJB-MJHT');
    expect(screen.markup()).toContain('Paired Build server.');
  });

  it('stops a waiting sign-in on cancel and when the screen closes', async () => {
    const signals: AbortSignal[] = [];
    const onSignInT3Connect = vi.fn(
      (session: { onPrompt: (p: { userCode: string; verificationUrl: string }) => void; signal: AbortSignal }) => {
        signals.push(session.signal);
        session.onPrompt({ userCode: 'WDJB-MJHT', verificationUrl: 'javascript:alert(1)' });
        return new Promise<string>(() => undefined);
      }
    );
    const screen = await mountConnect({ onSignInT3Connect });
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    // Only an https link is offered as a link.
    expect(screen.markup()).not.toContain('href="javascript');
    await click(byAttr(screen.view(), 'data-onb-signin-cancel', true));
    expect(signals[0].aborted).toBe(true);
    expect(screen.markup()).toContain('Sign-in cancelled.');
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    await screen.unmount();
    expect(signals[1].aborted).toBe(true);
  });

  it('pairs nothing in a preview, and says so', async () => {
    const onSignInT3Connect = vi.fn();
    const onDirectPair = vi.fn();
    const screen = await mountConnect({ mode: 'preview', onSignInT3Connect, onDirectPair });
    await click(byAttr(screen.view(), 'data-onb-signin', true));
    expect(screen.markup()).toContain('This is a preview, so nothing is paired here.');
    await click(byAttr(screen.view(), 'data-onb-pair-toggle', true));
    await type(byAttr(screen.view(), 'data-onb-pair-input', true), 'https://t3.example/pair#token=abcdef123');
    await click(byAttr(screen.view(), 'data-onb-pair-submit', true));
    expect(onSignInT3Connect).not.toHaveBeenCalled();
    expect(onDirectPair).not.toHaveBeenCalled();
  });
});

describe('Dusk on a phone', () => {
  it.each([
    ['the address in the settings', 'https://studio.example.ts.net/', 'https://studio.example.ts.net'],
    ['an address on the local network', 'http://192.168.1.20:8470', 'http://192.168.1.20:8470'],
    ['nothing on a new install', 'http://127.0.0.1:8470', null],
    ['nothing for a server that listens everywhere', 'http://0.0.0.0:8470', null],
    ['nothing without a word in the settings', undefined, null],
    ['nothing for a word that is no address', 'studio', null],
  ])('finds %s', (_, configured, expected) => {
    expect(phoneAddress(configured)).toBe(expected);
  });

  it('opens the steps from the reminder, and hides the reminder on request', async () => {
    const onDismiss = vi.fn();
    const pill = await mount(() => PhoneReminder({ address: 'https://studio.example.ts.net', onDismiss }));
    expect(pill.markup()).toContain(`${BRAND.name} on your phone`);
    expect(pill.markup()).not.toContain('studio.example.ts.net');
    await click(byAttr(pill.view(), 'data-onb-phone-open', true));
    expect(pill.markup()).toContain('role="dialog"');
    expect(pill.markup()).toContain('https://studio.example.ts.net');
    await call(byType(pill.view(), PhoneDialog).onClose);
    expect(pill.markup()).not.toContain('role="dialog"');
    await click(byAttr(pill.view(), 'data-onb-phone-dismiss', true));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('closes the window with Escape', async () => {
    const onClose = vi.fn();
    await mount(() => PhoneDialog({ address: null, onClose }));
    await settle();
    const { prevented } = await press(win, 'keydown', { key: 'Escape' });
    expect(prevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
