import { BRAND, TIDYING_ASK, TIDYING_DISCLOSURE, type ScanMachineState } from '@dusk/shared';
import { act, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorSetupResponse, ConnectorSetupService } from '@dusk/shared';
import { OnThisPhone } from '@/components/access/HomeScreenSteps';
import { PhoneCode } from '@/components/access/PhoneCode';
import { onDevice } from '@/components/access/__tests__/browser';
import { ToolList } from '../../connectors/ToolRow';
import { ToolScan } from '../../connectors/ToolScan';
import type { Tools, ToolsApi } from '../../connectors/useTools';
import { whatsappPlace } from '../../connectors/whatsapp-slot';
import { WhatsAppSetupRow } from '../../whatsapp/WhatsAppSetupRow';
import { BrowserAlertsRow } from '../BrowserAlertsRow';
import { ConnectorsStep, PREVIEW_TEXT } from '../ConnectorsStep';
import { flowReducer, initialFlowState, type FlowAction, type FlowState } from '../flow-state';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { idleScan, type ScanState } from '../import-plan';
import {
  defaultOnboardingPreferences,
  mergePreferences,
  type OnboardingMode,
  type OnboardingPreferences,
  type OnboardingPreferencesPatch,
} from '../onboarding-types';
import { PhoneDialog, PhoneReminder } from '../PhoneReminder';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { StepLayout } from '../StepLayout';
import { TidyingStep } from '../TidyingStep';
import { PlanCards } from '../../tidying/PlanCards';
import { claudePick, codexPick, pushStatus, scanResult } from './fixtures';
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

it('opens a screen at its top, also after one that was read to its end', async () => {
  const scrollTo = vi.fn();
  const title = { focus: vi.fn(), closest: (selector: string) => (selector === '.onb-stage-wrap' ? { scrollTo } : null) };
  await mount(() => {
    const screen = StepLayout({ step: 2, title: 'Connect', copy: '', children: null });
    (byAttr(screen, 'data-onb-title').ref as { current: unknown }).current = title;
    return screen;
  });
  expect(title.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
});

describe('the screen that shows what came in', () => {
  const laptop = { id: 'env-A', name: 'Laptop', thisDevice: true, threads: 12, state: 'read' } as const;
  const studio = { id: 'env-B', name: 'Studio', thisDevice: false, threads: 3, state: 'read' } as const;
  const { totals } = scanResult();
  const nothing = { userThreads: 0, buriedAsks: null, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } };
  const scanned = (patch: Parameters<typeof scanResult>[0] = {}): ScanState => ({ status: 'ready', result: scanResult(patch), error: null });
  const onRescan = vi.fn();
  const onContinue = vi.fn();

  const mountImport = (scan: ScanState = scanned(), live = true) => mount(() => ImportPreviewStep({ live, scan, onRescan, touch: false, onContinue, onBack: vi.fn() }));
  const markup = async (scan?: ScanState) => (await mountImport(scan)).markup();
  const text = (html: string, start: RegExp) => html.match(start)?.[1].replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'").replace(/\s+/g, ' ').trim();
  /** What the screen says: its title, its text, and its button without the key beside it. */
  const words = (html: string) => [
    text(html, /data-onb-title="true">(.*?)<\/h1>/), text(html, /class="onb-copy">(.*?)<\/p>/), text(html, /data-onb-continue="true"[^>]*>(.*?)<\/button>/)?.replace(' ↵', ''),
  ];
  const tiles = (html: string) => [...html.matchAll(/class="onb-led-label">(.*?)<\/div><div class="onb-led-num">(.*?)<\/div><div class="onb-led-sub">(.*?)</g)].map((m) => m.slice(1));
  const lines = (html: string) => [...html.matchAll(/data-onb-origin="[^"]*".*?<\/li>/g)].map((m) => m[0].replace(/<[^>]*>/g, ' ').replace(/^.*?>/, '').replace(/\s+/g, ' ').trim());

  it('shows how many threads were found and what is easy to miss, and says what to do on this screen', async () => {
    const html = await markup();
    expect(words(html)).toEqual([
      "Here's what we'll import",
      `4 asks are easy to miss, because newer messages came after them. ${BRAND.name} brings them back to you. Press Import to go on.`,
      'Import',
    ]);
    expect(tiles(html)).toEqual([['Threads', '15', 'You opened'], ['Asks', '4', 'Easy to miss']]);
    expect(html).toContain('Nothing in T3 is changed.');
    expect(words(await markup(scanned({ totals: { ...totals, buriedAsks: 1 } })))[1])
      .toBe(`1 ask is easy to miss, because newer messages came after it. ${BRAND.name} brings it back to you. Press Import to go on.`);
  });

  it.each([['nobody could count them', null], ['there are none', 0]])('says nothing about asks that are easy to miss when %s', async (_label, buriedAsks) => {
    const html = await markup(scanned({ totals: { ...totals, buriedAsks } }));
    expect(tiles(html)).toEqual([['Threads', '15', 'You opened']]);
    expect(words(html)[1]).toBe(`${BRAND.name} looks through these threads for asks that need you. Press Import to go on.`);
  });

  // Setup never used a workspace that was renamed, merged or split here.
  it('asks for no choice about the threads', async () => {
    const screen = await mountImport(scanned({ machines: [laptop, studio] }));
    expect(screen.markup()).not.toMatch(/workspace|rename|merge|split/i);
    const buttons = findAll(screen.view(), (el) => el.type === 'button').map((el) => Object.keys(el.props).find((name) => name.startsWith('data-onb-')) ?? 'back');
    expect(buttons.sort()).toEqual(['back', 'data-onb-continue', 'data-onb-rescan']);
    expect(findAll(screen.view(), (el) => el.type === 'input')).toEqual([]);
  });

  it('says in one line what the number leaves out, and nothing when it leaves out nothing', async () => {
    const leftOut = async (excluded: typeof totals.excluded) => text(await markup(scanned({ totals: { ...totals, excluded } })), /data-onb-left-out="true">(.*?)<\/p>/);
    expect(await leftOut(totals.excluded)).toBe(`Left out: 38 that agents started, 5 settled, 2 archived, 1 that ${BRAND.name} skips.`);
    expect(await leftOut({ ...nothing.excluded, settled: 5, total: 5 })).toBe('Left out: 5 settled.');
    expect(await leftOut(nothing.excluded)).toBeUndefined();
  });

  it('says nothing about tidying or plans, which have a screen of their own', async () => {
    const states: ScanState[] = [scanned(), idleScan, { status: 'error', result: null, error: 'down' }, scanned({ totals: nothing })];
    for (const scan of states) {
      expect(await markup(scan)).not.toMatch(/tidy|subscription|\bplans?\b|Codex|Claude|% left/i);
    }
  });

  describe('with the machines the threads came from', () => {
    it('names each one with its threads, also when it is the only one, and one that sent none with the reason', async () => {
      expect(lines(await markup(scanned({ machines: [laptop] })))).toEqual(['Laptop This device 12 threads']);
      const screen = await mountImport(scanned({ machines: [laptop, studio, { ...studio, id: 'env-C', name: 'Attic', threads: 0, state: 'sending' }] }));
      const html = screen.markup();
      expect(lines(html)).toEqual(['Laptop This device 12 threads', 'Studio 3 threads', 'Attic Still sending its threads']);
      // The threads that are here are not held back for the one that is on its way.
      expect(tiles(html)[0]).toEqual(['Threads', '15', 'You opened']);
      expect(byAttr(screen.view(), 'data-onb-import')['aria-busy']).toBe(false);
      const away = await markup(scanned({ machines: [laptop, { ...studio, threads: 0, state: 'off' }] }));
      expect(lines(away)).toEqual(['Laptop This device 12 threads', 'Studio Turned off']);
      expect(away).toContain('Turn on Studio in Settings, Connections, to bring in its threads.');
    });

    it('shows the line of the only machine while its threads are on their way, in place of numbers', async () => {
      const html = await markup(scanned({ connecting: true, totals: nothing, machines: [{ ...laptop, threads: 0, state: 'sending' }] }));
      expect(lines(html)).toEqual(['Laptop This device Still sending its threads']);
      expect(html).toContain('onb-skeleton');
      expect(tiles(html)).toEqual([]);
      expect(words(html)).toEqual(["Here's what we'll import", 'Reading your T3 threads. Nothing is changed.', 'Import']);
    });

    it('still says why when no thread came within a minute, and lists none after a read that failed', async () => {
      const machines = [{ ...laptop, threads: 0, state: 'sending' as const }, { ...studio, threads: 0, state: 'offline' as const }];
      const over: ScanState = { status: 'error', result: scanResult({ connecting: true, totals: nothing, machines }), error: 'late', waited: true };
      const html = await markup(over);
      expect(html).toContain('late');
      expect(lines(html)).toEqual(['Laptop This device Threads not here yet', 'Studio Offline']);
      expect(html).toContain('You can go on. The threads of Laptop come in by themselves.');
      expect(html).toContain('The threads of Studio come in once it is back online.');
      expect(html).not.toContain('onb-skeleton');
      expect(lines(await markup({ ...over, waited: undefined, stale: true }))).toEqual([]);
    });
  });

  it('says that there is nothing to import yet, and why, while no thread is there', async () => {
    const machines = (...states: ScanMachineState[]) => states.map((state, i) => ({ ...laptop, id: `env-${i}`, threads: 0, state }));
    // Also true when there are open threads, and the settings skip them all.
    for (const totals of [nothing, { ...nothing, excluded: { ...nothing.excluded, filtered: 3, total: 3 } }]) {
      const html = await markup(scanned({ totals, machines: machines('read', 'read') }));
      expect(words(html)).toEqual(['Nothing to import yet', `T3 has no open threads to import. ${BRAND.name} picks up new ones by itself.`, 'Continue']);
      expect(html).not.toMatch(/no open threads(?! to import)/i);
    }
    for (const state of ['off', 'signed_out', 'offline'] as const) {
      expect(words(await markup(scanned({ totals: nothing, machines: machines('read', state) }))), state)
        .toEqual(['Nothing to import yet', 'No threads came in. The card says why.', 'Continue']);
    }
    // One is still sending, until setup stops waiting for it.
    const sending = scanned({ totals: nothing, machines: machines('read', 'sending') });
    expect(words(await markup(sending))[1]).toBe('No threads are here yet. The card says which machine is still sending them.');
    expect(words(await markup({ ...sending, waited: true }))[1]).toBe('No threads came in. The card says why.');
    const waited = scanned({ connecting: true, totals: nothing, machines: machines('sending') });
    expect(words(await markup({ ...waited, status: 'error', error: 'late', waited: true }))).toEqual(['Nothing to import yet', 'No threads were read. Nothing is changed.', 'Continue']);
  });

  it('says after a read that failed that the threads could not be read, not that there are none', async () => {
    for (const result of [null, scanResult({ totals })]) {
      expect(words(await markup({ status: 'error', result, error: 'down', stale: true })))
        .toEqual(['Your threads could not be read', 'Press Scan again, or Continue to go on without them for now.', 'Continue']);
    }
  });

  it('marks the sample as one and says where to connect T3', async () => {
    const sample = scanned({ source: 'synthetic', t3Connected: false, machines: [], totals: { ...totals, excluded: nothing.excluded } });
    const html = await markup(sample);
    expect(html).toContain('data-onb-sample');
    expect(words(html)).toEqual([
      'Nothing to import yet',
      `T3 is not connected. The card shows a sample of what ${BRAND.name} would find. Connect T3 on step 2 to see your own threads.`,
      'Continue',
    ]);
    expect(tiles(html)).toEqual([['Threads', '15', 'You opened'], ['Asks', '4', 'Easy to miss']]);
    expect(lines(html)).toEqual([]);
    expect(html).not.toContain('Left out');
    // Step 2 of a replay connects nothing.
    expect(words((await mountImport(sample, false)).markup())[1]).toContain('Connect T3 in Settings, Connections, to see your own threads.');
  });

  it('keeps Scan again in its place while the scan it started runs', async () => {
    const screen = await mountImport({ ...scanned(), status: 'loading' });
    const again = byAttr(screen.view(), 'data-onb-rescan', true);
    expect(again['aria-disabled']).toBe(true);
    onRescan.mockClear();
    await click(again);
    expect(onRescan).not.toHaveBeenCalled();
  });

  it('shows loading, and a failed scan with retry', async () => {
    const loading = await markup({ ...idleScan, status: 'loading' });
    expect(loading).toContain('onb-skeleton');
    expect(words(loading)).toEqual(["Here's what we'll import", 'Reading your T3 threads. Nothing is changed.', 'Import']);

    const failed = await mountImport({ status: 'error', result: null, error: 'T3 did not answer' });
    expect(failed.markup()).toContain('T3 did not answer');
    await click(byAttr(failed.view(), 'data-onb-retry', true));
    expect(onRescan).toHaveBeenCalled();
    await click(byAttr(failed.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalled();
  });
});

describe('the plan for tidying', () => {
  const onCheckAgain = vi.fn();
  const onContinue = vi.fn();
  const scanned = (patch: Parameters<typeof scanResult>[0] = {}): ScanState => ({ status: 'ready', result: scanResult(patch), error: null });
  const plans = (patch: Partial<ReturnType<typeof scanResult>['maintenance']> = {}) => scanned({ maintenance: { ...scanResult().maintenance, ...patch } });

  /** The step with the flow's own state behind it. */
  async function mountTidying(patch: Partial<FlowState> = {}, touch = false) {
    const box: { flow: FlowState } = { flow: { ...initialFlowState(defaultOnboardingPreferences(), 4), scan: scanned(), ...patch } };
    let read: (action: FlowAction) => void = () => undefined;
    const screen = await mount(() => {
      const [flow, setFlow] = useState(box.flow);
      box.flow = flow;
      read = (action) => setFlow((current) => flowReducer(current, action));
      return TidyingStep({
        flow, touch, onCheckAgain, onContinue, onBack: vi.fn(),
        onPick: (pick) => setFlow((current) => flowReducer(current, { type: 'pick', pick })),
      });
    });
    return { screen, box, read: (action: FlowAction) => read(action) };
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
    expect(html).toContain('Set one up in T3, under Settings, Providers. Then press Check again.');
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

  const chat = {
    providerInstanceId: 'chat', displayName: 'ChatGPT', shortBadge: 'CH', accentColor: null, driver: 'codex',
    reason: 'T3 keeps this sign-in to itself.', advice: 'To use this account, sign in to Codex itself.',
  };

  it('names the plans that cannot tidy with the reason, below the cards or in their place', async () => {
    const said = 'T3 keeps this sign-in to itself. To use this account, sign in to Codex itself.';
    const beside = (await mountTidying({ scan: plans({ leftOut: [chat] }) })).screen.markup();
    expect(beside).toMatch(new RegExp(`role="radiogroup".*These plans cannot tidy.*data-provider-logo="codex".*ChatGPT.*${said}`, 's'));
    const alone = (await mountTidying({ scan: plans({ candidates: [], leftOut: [chat] }) })).screen.markup();
    expect(alone).toMatch(new RegExp(`None of your plans can tidy yet.*See below what helps, then press Check again.*ChatGPT.*${said}`, 's'));
    expect(alone).not.toContain('No plan to pick yet');
    expect(alone).not.toContain('These plans cannot tidy');
    expect((await mountTidying()).screen.markup()).not.toContain('These plans cannot tidy');
  });

  it('shows that "Check again" looks, and what came of it, with the text and the rows still there', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T09:00:00.000Z') });
    const none = plans({ candidates: [], leftOut: [chat] });
    const { screen, read } = await mountTidying({ scan: { ...none, result: { ...none.result!, scannedAt: '2026-12-24T08:57:00.000Z' } } });
    expect(screen.markup()).toContain('Last checked 3 min ago. No plan can tidy yet.');
    onCheckAgain.mockImplementation(() => read({ type: 'scan-start' }));
    const again = () => byAttr(screen.view(), 'data-onb-check-again', true);
    await click(again());
    const looks = () => {
      const html = screen.markup();
      expect(html).toMatch(/None of your plans can tidy yet.*ChatGPT.*asks you in Needs You as soon as there is a plan\./s);
      expect(html).not.toContain('onb-skeleton');
      return /data-plan-checked[^>]*>([^<]*)</.exec(html)![1];
    };
    expect(looks()).toBe('Checking T3…');
    // A second press while it looks asks nothing more. The button keeps the keyboard's place.
    expect(again()).toMatchObject({ 'aria-disabled': true });
    expect(again().disabled).toBeUndefined();
    await click(again());
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    await act(async () => read({ type: 'scan-done', result: none.result! }));
    expect(looks()).toBe('Checking T3…');
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(looks()).toBe('Last checked just now. No plan can tidy yet.');
    expect(again()['aria-disabled']).toBeUndefined();

    // A plan that came in takes the place of that text right away.
    await click(again());
    await act(async () => read({ type: 'scan-done', result: scanResult() }));
    expect(screen.markup()).toMatch(/Checking T3….*role="radiogroup"/s);
    expect(screen.markup()).not.toContain('data-no-plan');
  });

  it('keeps the cards, the pick and the sentence while it looks again, with only the button off', async () => {
    const { screen, read } = await mountTidying({ pick: codexPick, scan: plans({ leftOut: [chat] }) });
    onCheckAgain.mockImplementation(() => read({ type: 'scan-start' }));
    await click(byAttr(screen.view(), 'data-onb-check-again', true));
    const html = screen.markup();
    expect(html).toMatch(/Checking T3….*role="radiogroup".*aria-checked="true".*These plans cannot tidy.*Reading your plans/s);
    for (const gone of ['onb-skeleton', 'onb-cap', 'Tidy with']) expect(html).not.toContain(gone);
    expect(foot(screen)).toBe('agree');
    expect(button(screen).disabled).toBe(true);
    // A card can be picked meanwhile, and the button goes by the new list once it is there.
    await call(byType(screen.view(), PlanCards).onPick, claudePick);
    expect(button(screen).disabled).toBe(true);
    await act(async () => read({ type: 'scan-done', result: scanResult() }));
    expect(button(screen).disabled).toBe(false);
    expect(screen.markup()).toContain('Tidy with Claude');
    expect(screen.markup()).not.toContain('These plans cannot tidy');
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
    const stuck = await mountTidying({ ...flow, scan: plans({ leftOut: [{ ...chat, providerInstanceId: 'new-plan' }] }) });
    expect(stuck.screen.markup()).toContain('You picked ChatGPT in another window. It cannot tidy. The reason is below.');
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

  it('does not say that the plan agreed to before stays where a row says why it cannot tidy', async () => {
    const plan = { providerInstanceId: 'chat', model: 'small', effort: null };
    const prefs = { ...defaultOnboardingPreferences(), maintenanceModel: plan, maintenanceConsent: { plan, profile: 'env-A' } };
    const notes = ['T3 did not answer, so this list may be out of date. Press Check again in a moment.'];
    // With no card there is nothing to press but to go on. With one, the person picks it.
    for (const [candidates, now] of [[[], 'later'], [scanResult().maintenance.candidates, 'off']] as const) {
      const { screen } = await mountTidying({ prefs, pick: plan, scan: plans({ candidates: [...candidates], leftOut: [chat], notes }) });
      expect(foot(screen)).toBe(now);
      expect(screen.markup()).toContain('T3 keeps this sign-in to itself.');
      expect(screen.markup()).not.toContain('stays');
    }
  });

  it('says that tidying stays on the plan it uses now, where it has one, rather than that it will ask', async () => {
    const { screen } = await mountTidying({ scan: plans({ candidates: [], inUse: codexPick, notes: ['T3 did not send its list of plans.'] }) });
    expect(foot(screen)).toBe('later');
    expect(screen.markup()).toContain('You can go on. Tidying stays on the plan it uses now.');
    expect(screen.markup()).not.toContain('asks you in Needs You');
    // Not where a row says that this very plan cannot tidy, whether T3 answered or not.
    for (const notes of [[], ['T3 did not send its list of plans.']]) {
      const stuck = await mountTidying({ scan: plans({ candidates: [], leftOut: [chat], inUse: { ...codexPick, providerInstanceId: 'chat' }, notes }) });
      expect(foot(stuck.screen)).toBe('later');
      expect(stuck.screen.markup()).toMatch(/ChatGPT.*You can go on\. \S+ shows a card in Needs You until one of your plans can tidy\./s);
    }
  });

  it('shows no key cap on a touch screen or while the button is off', async () => {
    expect((await mountTidying({ pick: codexPick })).screen.markup()).toContain('onb-cap');
    expect((await mountTidying()).screen.markup()).not.toContain('onb-cap');
    expect((await mountTidying({ pick: codexPick }, true)).screen.markup()).not.toContain('onb-cap');
  });
});

describe('the tools', () => {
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
      connect: vi.fn(), revoke: vi.fn(), probe: vi.fn(), startOAuth: vi.fn(), startNewFile: vi.fn(),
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

describe('the last screen: alerts, quiet hours and mobile', () => {
  function mountAlerts(extra: Partial<Parameters<typeof QuietHoursMobileStep>[0]> = {}) {
    const { box, usePrefs } = withPrefs(defaultOnboardingPreferences());
    const onFinish = vi.fn();
    return mount(() => {
      const { prefs, onPrefsChange } = usePrefs();
      return QuietHoursMobileStep({
        live: true,
        pushStatus: pushStatus(),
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

  it('does not read as if alerts were on until a browser gets them', async () => {
    const waits = 'These choices count once alerts are on.';
    const none = await mountAlerts();
    expect(none.screen.markup()).toContain(waits);
    expect(byType(none.screen.view(), BrowserAlertsRow)).toMatchObject({ live: true, pushStatus: pushStatus() });
    const some = await mountAlerts({ pushStatus: pushStatus(1) });
    expect(some.screen.markup()).not.toContain(waits);
  });

  it('opens the app, and shows saving and errors', async () => {
    const { screen, onFinish } = await mountAlerts();
    await click(byAttr(screen.view(), 'data-onb-finish', true));
    expect(onFinish).toHaveBeenCalled();
    const saving = await mountAlerts({ finishing: true, finishError: 'Setup was not saved. Try again.' });
    expect(byAttr(saving.screen.view(), 'data-onb-finish', true).disabled).toBe(true);
    expect(saving.screen.markup()).toContain('Setup was not saved. Try again.');
  });

  it('has the code for a phone on a computer, and the Home Screen steps on the phone itself', async () => {
    onDevice('mac');
    const computer = await mountAlerts();
    expect(computer.screen.markup()).toContain(`${BRAND.name} on your phone</h2>`);
    expect(findAll(computer.screen.view(), (el) => el.type === PhoneCode)).toHaveLength(1);
    expect(findAll(computer.screen.view(), (el) => el.type === OnThisPhone)).toHaveLength(0);
    onDevice('iphone');
    const phone = await mountAlerts();
    expect(findAll(phone.screen.view(), (el) => el.type === PhoneCode)).toHaveLength(0);
    expect(findAll(phone.screen.view(), (el) => el.type === OnThisPhone)).toHaveLength(1);
    expect(phone.screen.markup()).toContain('Add to Home Screen');
  });
});

describe('Dusk on a phone', () => {
  it('opens the code from the reminder, and hides the reminder on request', async () => {
    const onDismiss = vi.fn();
    const pill = await mount(() => PhoneReminder({ show: true, onDismiss }));
    expect(pill.markup()).toContain(`${BRAND.name} on your phone`);
    expect(pill.markup()).not.toContain('role="dialog"');
    await click(byAttr(pill.view(), 'data-onb-phone-open', true));
    expect(pill.markup()).toContain('role="dialog"');
    expect(pill.markup()).toContain('data-phone-code="loading"');
    await call(byType(pill.view(), PhoneDialog).onClose);
    expect(pill.markup()).not.toContain('role="dialog"');
    await click(byAttr(pill.view(), 'data-onb-phone-dismiss', true));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('goes once a phone is signed in, but never closes the window that says so', async () => {
    let show = true;
    let again = () => {};
    const pill = await mount(() => {
      const [, setTurn] = useState(0);
      again = () => setTurn((turn) => turn + 1);
      return PhoneReminder({ show, onDismiss: vi.fn() });
    });
    await click(byAttr(pill.view(), 'data-onb-phone-open', true));
    show = false;
    await call(again);
    expect(pill.markup()).toContain('role="dialog"');
    await call(byType(pill.view(), PhoneDialog).onClose);
    expect(pill.markup()).toBe('');
  });

  it('closes the window with Escape', async () => {
    const onClose = vi.fn();
    await mount(() => PhoneDialog({ onClose }));
    await settle();
    const { prevented } = await press(win, 'keydown', { key: 'Escape' });
    expect(prevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
