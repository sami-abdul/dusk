import { BRAND, machineClusterId } from '@dusk/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorSetupResponse, ConnectorSetupService } from '@dusk/shared';
import { ConnectPanel } from '../../connectors/ConnectPanel';
import { ConnectorsStep, type ConnectorsStepApi } from '../ConnectorsStep';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { idleScan, candidateChoice, type ScanState } from '../import-plan';
import { MobilePairDialog, MobilePairPill } from '../MobilePairPill';
import { MobilePairQr } from '../MobilePairQr';
import {
  defaultOnboardingPreferences,
  mergePreferences,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
} from '../onboarding-types';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { candidates, pairSession, scanResult } from './fixtures';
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
  const smart = scanResult().maintenance.smartDefault;
  const onRescan = vi.fn();
  const onContinue = vi.fn();

  function mountImport(scan: ScanState = ready, maintenanceModel: OnboardingPreferences['maintenanceModel'] = smart) {
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), maintenanceModel });
    return mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return ImportPreviewStep({ scan, prefs, onPrefsChange, onRescan, touch: false, onContinue, onBack: vi.fn() });
    }).then((screen) => ({ screen, box }));
  }

  it('shows what the read-only scan found and the smart default', async () => {
    const { screen } = await mountImport();
    const html = screen.markup();
    expect(html).toContain('4 asks were buried under later agent turns.');
    expect(html).toContain('Then pick the T3 subscription');
    expect(html).not.toContain('keep things tidy');
    expect(html).toContain('38 agent threads left out');
    expect(html).not.toContain('subagents');
    expect(html).not.toContain('Read-only until you send');
    expect(html).toContain('Rename or merge below');
    for (const label of ['Payments API', 'Mobile Checkout', 'Design System', '82% left', '12% left', 'Recommended', 'Background tidying', 'Tidying sends the text of waiting messages to the plan you pick, and to another of your plans when that one can&#x27;t run.']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('closes reviews of pull requests that merged or closed');
    expect(html).toContain('Picked Codex: it has the most room left (82%).');
    expect(html).toContain('data-onb-model="codex-main" aria-checked="true"');
    // Real provider logos in place of the letter circles.
    expect(html).toContain('data-provider-logo="codex"');
    expect(html).toContain('data-provider-logo="claudeAgent"');
    expect(html).not.toContain('data-onb-rules-only');
  });

  it('keeps the chosen plan and what tidying sends in the fixed foot by Import, said once', async () => {
    const { screen } = await mountImport();
    const html = screen.markup();
    const sentence = 'Tidying sends the text of waiting messages to the plan you pick, and to another of your plans when that one can&#x27;t run.';
    expect(html.split(sentence)).toHaveLength(2);
    const foot = html.slice(html.indexOf('onb-float-foot'));
    expect(foot).toContain(sentence);
    expect(foot).toContain('Codex · Model Mini');
    expect(foot.indexOf(sentence)).toBeLessThan(foot.indexOf('data-onb-continue'));
    expect(byAttr(screen.view(), 'data-onb-foot-plan', true)).toBeTruthy();
  });

  it('names the effort in the foot, and no plan whose model or effort the scan no longer offers', async () => {
    const html = (await mountImport()).screen.markup();
    const foot = html.slice(html.indexOf('data-onb-foot-plan'));
    expect(foot.slice(0, foot.indexOf('data-onb-tidy-sends'))).toContain('Low');
    const gone = await mountImport(ready, { providerInstanceId: 'codex-main', model: 'retired-model', effort: 'low' });
    expect(hasAttr(gone.screen.view(), 'data-onb-foot-plan')).toBe(false);
    const oddEffort = await mountImport(ready, { providerInstanceId: 'codex-main', model: 'model-mini', effort: 'extreme' });
    expect(hasAttr(oddEffort.screen.view(), 'data-onb-foot-plan')).toBe(false);
  });

  it('names no plan in the foot while the scan is still reading', async () => {
    const { screen } = await mountImport({ status: 'loading', result: null, error: null });
    expect(hasAttr(screen.view(), 'data-onb-foot-plan')).toBe(false);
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
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), maintenanceModel: smart, workspaceOverrides: saved });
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

  it('saves nothing for old machine choices while a machine is still sending its threads', async () => {
    const lab = machineClusterId('ws:lab');
    const saved = [{ clusterId: 'ws:lab', label: 'Old' }];
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), maintenanceModel: smart, workspaceOverrides: saved });
    const cluster = { id: lab, label: 'Lab', suggestedLabel: 'Lab', threadCount: 2, buriedAskCount: 0, projectCount: 0, mergedFrom: [] };
    const scan: ScanState = { status: 'ready', result: scanResult({ clusters: [cluster], connecting: true }), error: null };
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
    const { box, usePrefs } = withPrefs({ ...defaultOnboardingPreferences(), maintenanceModel: smart, workspaceOverrides: saved });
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

  it('picks a maintenance model, its model and effort, with no rules-only switch', async () => {
    const { screen, box } = await mountImport();
    await type(byAttr(screen.view(), 'data-onb-effort-select', true), 'medium');
    expect(box.prefs.maintenanceModel).toEqual({ ...smart, effort: 'medium' });
    await type(byAttr(screen.view(), 'data-onb-model-select', true), 'model-large');
    expect(box.prefs.maintenanceModel).toMatchObject({ model: 'model-large', effort: 'medium' });

    await click(byAttr(screen.view(), 'data-onb-model', 'claude-side'));
    expect(box.prefs.maintenanceModel).toEqual(candidateChoice(candidates[1]));
    expect(screen.markup()).not.toContain('Picked Codex');
    expect(hasAttr(screen.view(), 'data-onb-rules-only')).toBe(false);
  });

  it('moves between subscriptions with the arrow keys', async () => {
    const { screen, box } = await mountImport();
    const group = findAll(screen.view(), (el) => el.props.role === 'radiogroup')[0].props;
    expect(await key(group, 'ArrowDown')).toMatchObject({ prevented: true });
    expect(box.prefs.maintenanceModel).toMatchObject({ providerInstanceId: 'claude-side' });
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

  it('says plainly when no subscription can run tidying', async () => {
    const reason = 'No T3 subscription on this machine can tidy yet. The fixed rules still run.';
    const none = scanResult({ maintenance: { candidates: [], smartDefault: null, reason, profile: 'env-A' } });
    const { screen } = await mountImport({ status: 'ready', result: none, error: null }, null);
    expect(screen.markup()).toContain(reason);
    expect(findAll(screen.view(), (el) => el.props.role === 'radiogroup')).toHaveLength(0);
  });

  it('lists every subscription with no fold, in the order the server ranked them', async () => {
    const extra = (id: string, headroomPct: number | null, driver: string) => ({
      ...candidates[1],
      providerInstanceId: id,
      displayName: id,
      driver,
      quota: { ...candidates[1].quota, headroomPct },
    });
    const many = scanResult({
      maintenance: {
        ...scanResult().maintenance,
        candidates: [...candidates, extra('spare-b', 64, 'codex'), extra('spare-a', 30, 'claudeAgent'), extra('spare-c', null, 'mystery')],
      },
    });
    const { screen, box } = await mountImport({ status: 'ready', result: many, error: null });
    const order = () => findAll(screen.view(), (el) => typeof el.props['data-onb-model'] === 'string').map((el) => el.props['data-onb-model']);
    expect(order()).toEqual(['codex-main', 'claude-side', 'spare-b', 'spare-a', 'spare-c']);
    expect(hasAttr(screen.view(), 'data-onb-more-models')).toBe(false);
    // A driver with no known mark keeps its letter circle.
    expect(screen.markup()).not.toContain('data-provider-logo="mystery"');
    await click(byAttr(screen.view(), 'data-onb-model', 'spare-c'));
    expect(box.prefs.maintenanceModel).toMatchObject({ providerInstanceId: 'spare-c' });
  });

  it('shows loading, a failed scan with retry, and a sample', async () => {
    const loading = await mountImport({ ...idleScan, status: 'loading' }, null);
    expect(loading.screen.markup()).toContain('onb-skeleton');
    expect(loading.screen.markup()).toContain('Reading your T3 threads. Nothing is changed.');

    const failed = await mountImport({ status: 'error', result: null, error: 'T3 did not answer' }, null);
    expect(failed.screen.markup()).toContain('T3 did not answer');
    await click(byAttr(failed.screen.view(), 'data-onb-retry', true));
    expect(onRescan).toHaveBeenCalled();
    await click(byAttr(failed.screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalled();

    const sample = scanResult({ source: 'synthetic', notes: ['T3 is not connected on this host, so this preview shows a sample.'] });
    const synthetic = await mountImport({ status: 'ready', result: sample, error: null });
    expect(synthetic.screen.markup()).toContain('data-onb-sample');
    expect(synthetic.screen.markup()).toContain('this preview shows a sample');
  });
});

describe('screen 4: connectors', () => {
  const service = (patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
    id: 'linear', name: 'Linear', blurb: 'Issues assigned to you and due', sendPolicy: 'read_only',
    status: 'disconnected', authMode: null, accountLabel: null, methods: ['api_key'],
    apiKey: { fields: [{ id: 'apiKey', label: 'Personal API key', secret: true, placeholder: 'lin_api_…' }], helpUrl: 'https://linear.app/settings/account/security', helpText: 'Make a key.' },
    ghLogin: null, usedBy: [], ...patch,
  });
  const setupOf = (services: ConnectorSetupService[], patch: Partial<ConnectorSetupResponse> = {}): ConnectorSetupResponse => ({
    services, plan: [{ source: 'gh_cli', label: 'GitHub CLI', detail: 'Runs gh auth status.' }], lastCheck: null, t3Reachable: false, ...patch,
  });

  async function mountConnectors(api: ConnectorsStepApi, mode: 'first-run' | 'preview' = 'first-run') {
    const onContinue = vi.fn();
    const screen = await mount(() => ConnectorsStep({ mode, touch: false, onContinue, onBack: vi.fn(), api }));
    await settle();
    return { screen, onContinue };
  }

  it('lists every service with its own Connect, the new line, and no disk promise', async () => {
    const api: ConnectorsStepApi = {
      getSetup: vi.fn(async () => setupOf([service(), service({ id: 'github', name: 'GitHub', methods: ['api_key'] })])),
      runMachineCheck: vi.fn(), connect: vi.fn(), startOAuth: vi.fn(),
    };
    const { screen } = await mountConnectors(api);
    const html = screen.markup();
    expect(html).toContain("Pull requests, issues and email that need you show up next to your agents&#x27; asks.");
    expect(html).not.toContain('never sweeps your disk');
    expect(html).not.toContain('No MCP servers are paired in T3 yet');
    expect(hasAttr(screen.view(), 'data-onb-connect', 'linear')).toBe(true);
    expect(hasAttr(screen.view(), 'data-onb-connect', 'github')).toBe(true);
    // Before pairing, the screen says Dusk cannot ask T3, not that T3 has nothing.
    expect(hasAttr(screen.view(), 'data-onb-t3-note', true)).toBe(true);
    expect(api.runMachineCheck).not.toHaveBeenCalled();
  });

  it('runs the machine check only when pressed', async () => {
    const checked = setupOf([service()], {
      lastCheck: { checkedAt: 'now', ghLogin: null, mcpServers: [], settingsFileServices: [],
        sources: [{ source: 'gh_cli', label: 'GitHub CLI', state: 'none', summary: 'Installed, but not signed in.' }] },
    });
    const api: ConnectorsStepApi = {
      getSetup: vi.fn(async () => setupOf([service()])), runMachineCheck: vi.fn(async () => checked), connect: vi.fn(), startOAuth: vi.fn(),
    };
    const { screen } = await mountConnectors(api);
    expect(hasAttr(screen.view(), 'data-onb-check-plan', true)).toBe(true);
    await click(byAttr(screen.view(), 'data-onb-run-check', true));
    await settle();
    expect(api.runMachineCheck).toHaveBeenCalledTimes(1);
    expect(screen.markup()).toContain('Installed, but not signed in.');
  });

  it('connects with a pasted key on the spot and shows it connected', async () => {
    const connect = vi.fn(async () => ({ ok: true as const, service: service({ status: 'connected', authMode: 'api_key', accountLabel: 'me@example.test' }) }));
    const api: ConnectorsStepApi = { getSetup: vi.fn(async () => setupOf([service()])), runMachineCheck: vi.fn(), connect, startOAuth: vi.fn() };
    const { screen } = await mountConnectors(api);
    await click(byAttr(screen.view(), 'data-onb-connect', 'linear'));
    await call(byType(screen.view(), ConnectPanel).onConnect, { method: 'api_key', values: { apiKey: 'lin_api_test' } });
    await settle();
    expect(connect).toHaveBeenCalledWith('linear', { method: 'api_key', values: { apiKey: 'lin_api_test' } });
    expect(screen.markup()).toContain('Connected as me@example.test');
    expect(screen.markup()).toContain('1 connected');
  });

  it('offers the GitHub CLI sign-in the check found, and says when nothing works yet', async () => {
    const connect = vi.fn(async () => ({ ok: true as const, service: service({ id: 'github', name: 'GitHub', status: 'connected', authMode: 'gh_cli', accountLabel: 'octocat' }) }));
    const api: ConnectorsStepApi = {
      getSetup: vi.fn(async () => setupOf([
        service({ id: 'github', name: 'GitHub', methods: ['gh_cli', 'api_key'], ghLogin: 'octocat' }),
        service({ id: 'outlook-zoho', name: 'Outlook / Zoho Mail', methods: [], apiKey: null }),
      ])),
      runMachineCheck: vi.fn(), connect, startOAuth: vi.fn(),
    };
    const { screen } = await mountConnectors(api);
    await click(byAttr(screen.view(), 'data-onb-connect', 'outlook-zoho'));
    expect(screen.markup()).toContain('Sign-in for Outlook / Zoho Mail is not available yet.');
    await click(byAttr(screen.view(), 'data-onb-connect', 'github'));
    expect(screen.markup()).toContain('Use the GitHub CLI, signed in as octocat');
    await call(byType(screen.view(), ConnectPanel).onConnect, { method: 'gh_cli' });
    await settle();
    expect(connect).toHaveBeenCalledWith('github', { method: 'gh_cli' });
    expect(screen.markup()).toContain('Connected as octocat through the GitHub CLI');
  });

  it('connects nothing in a replay of setup', async () => {
    const connect = vi.fn();
    const startOAuth = vi.fn();
    const api: ConnectorsStepApi = {
      getSetup: vi.fn(async () => setupOf([service({ id: 'github', name: 'GitHub', methods: ['gh_cli', 'api_key'], ghLogin: 'octocat' })])),
      runMachineCheck: vi.fn(), connect, startOAuth,
    };
    const { screen } = await mountConnectors(api, 'preview');
    await click(byAttr(screen.view(), 'data-onb-connect', 'github'));
    await call(byType(screen.view(), ConnectPanel).onConnect, { method: 'gh_cli' });
    await settle();
    expect(connect).not.toHaveBeenCalled();
    expect(screen.markup()).toContain('This is a preview, so nothing is saved here.');
  });

  it('continues with nothing connected', async () => {
    const api: ConnectorsStepApi = { getSetup: vi.fn(async () => setupOf([service()])), runMachineCheck: vi.fn(), connect: vi.fn(), startOAuth: vi.fn() };
    const { screen, onContinue } = await mountConnectors(api);
    await click(byAttr(screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});

describe('screen 5: alerts, quiet hours and mobile', () => {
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

  it('puts the pairing code off until later and brings it back', async () => {
    const { screen } = await mountAlerts();
    await call(byType(screen.view(), MobilePairQr).onLater);
    expect(screen.markup()).toContain('Pair later from the sidebar.');
    await click(byAttr(screen.view(), 'data-onb-show-code', true));
    expect(hasAttr(screen.view(), 'data-onb-qr-collapsed')).toBe(false);
  });

  it('plays the lock screen alert without sending anything', async () => {
    const { screen } = await mountAlerts();
    await click(byAttr(screen.view(), 'data-onb-push-approve', true));
    expect(screen.markup()).toContain('Approved from the lock screen');
    expect(http).not.toHaveBeenCalled();
  });
});

describe('mobile pairing', () => {
  it('draws a real QR from the server rows, counts down, and renews after expiry', async () => {
    vi.useFakeTimers();
    http.mockImplementation(async () => reply({ ok: true, session: pairSession(600_000) }));
    const qr = await mount(() => MobilePairQr({}));
    await settle();
    expect(http).toHaveBeenCalledWith('/api/onboarding/mobile-pair-code', expect.objectContaining({ method: 'POST' }));
    let html = qr.markup();
    expect(html).toContain('data-onb-qr-svg');
    expect(html).toContain('viewBox="0 0 29 29"');
    expect(html).toContain('<path d="M4 4h1v1h-1z');
    expect(html).toContain('ABCD-EF23');
    expect(html).toContain('Scan to pair · 10:00');
    expect(html).not.toContain('code=secret');
    expect(html).toContain('href="https://example.test/beta"');
    expect(html).toContain('aria-disabled="true"');

    await act(async () => vi.advanceTimersByTime(61_000));
    expect(qr.markup()).toContain('Scan to pair · 8:59');
    await act(async () => vi.advanceTimersByTime(540_000));
    expect(qr.markup()).toContain('Code expired. Make a new one.');
    await click(byAttr(qr.view(), 'data-onb-qr-retry', true));
    await settle();
    expect(http).toHaveBeenCalledTimes(2);
    expect(qr.markup()).toContain('Scan to pair · 10:00');
  });

  it('shows the server error when a code cannot be made', async () => {
    http.mockResolvedValue(reply({ ok: false, error: 'Too many pairing codes. Wait a minute and try again.' }, 429));
    const qr = await mount(() => MobilePairQr({}));
    await settle();
    expect(qr.markup()).toContain('Too many pairing codes. Wait a minute and try again.');
    expect(hasAttr(qr.view(), 'data-onb-qr-retry', true)).toBe(true);
  });

  it('opens the quick dialog from the sidebar pill and hides the pill on request', async () => {
    const onDismiss = vi.fn();
    http.mockImplementation(async () => reply({ ok: true, session: pairSession(600_000) }));
    const pill = await mount(() => MobilePairPill({ onDismiss }));
    expect(pill.markup()).toContain(`Pair ${BRAND.name} Mobile`);
    await click(byAttr(pill.view(), 'data-onb-pair-open', true));
    expect(pill.markup()).toContain('role="dialog"');
    await call(byType(pill.view(), MobilePairDialog).onClose);
    expect(pill.markup()).not.toContain('role="dialog"');
    await click(byAttr(pill.view(), 'data-onb-pair-dismiss', true));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog with Escape', async () => {
    http.mockImplementation(async () => reply({ ok: true, session: pairSession(600_000) }));
    const onClose = vi.fn();
    await mount(() => MobilePairDialog({ onClose }));
    await settle();
    const { prevented } = await press(win, 'keydown', { key: 'Escape' });
    expect(prevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
