import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIDYING_ASK, TIDYING_DISCLOSURE, type AutomationSettingsState, type TidyingPlans } from '@dusk/shared';
import { candidates, planWith } from '../../onboarding/__tests__/fixtures';
import { byAttr, byType, click, hasAttr, mount, reply, settle, stubWindow, unmountAll, type Mounted } from '../../onboarding/__tests__/harness';
import { NoPlans } from '../../tidying/NoPlans';
import { PlanCards } from '../../tidying/PlanCards';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import { TidyingPlanSection, type PlanChange } from '../TidyingPlanSection';

const [codex, claude] = candidates;
const http = vi.fn<(url: string) => Promise<unknown>>();
const onSave = vi.fn<(change: PlanChange) => void>();
const onReload = vi.fn();
let win: ReturnType<typeof stubWindow>;

const listOf = (patch: Partial<TidyingPlans> = {}): TidyingPlans => ({ candidates: [codex, claude], inUse: null, profile: 'env-A', notes: [], ...patch });
const settingsWith = (patch: Partial<AutomationSettingsState> = {}): AutomationSettingsState => ({
  enabled: true, provider: '', model: '', effort: null, intervalMinutes: 15, tasks: [], recentRuns: [], updatedAt: null,
  providerNote: null, suggestedPlan: null, profile: 'env-A', sorting: true, discovery: true, ...patch,
});
const onCodex = { provider: 'codex-main', model: 'model-mini', effort: 'low' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', (url: string) => http(url));
  win = stubWindow({ sessionStorage: { length: 0 } });
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  onSave.mockReset();
  onReload.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answer = (plans: TidyingPlans) => ({ ...reply({ plans }), headers: new Headers({ 'content-type': 'application/json' }) });

async function open(plans: TidyingPlans | null = listOf(), patch: Partial<AutomationSettingsState> = {}, saved?: string) {
  if (plans) http.mockResolvedValue(answer(plans));
  else http.mockRejectedValue(new Error('offline'));
  const box: { set: (patch: Partial<AutomationSettingsState>) => Promise<void> } = { set: async () => undefined };
  const screen = await mount(() => {
    const [settings, setSettings] = useState(settingsWith(patch));
    box.set = async (next) => {
      await act(async () => setSettings((was) => ({ ...was, ...next })));
      await settle();
    };
    return TidyingPlanSection({ settings, saving: false, saved, onSave, onReload });
  });
  await settle();
  return { screen, ...box, set: (next: Partial<AutomationSettingsState>) => box.set(next) };
}

const cards = (screen: Mounted) => byType(screen.view(), PlanCards) as unknown as Parameters<typeof PlanCards>[0];
const pickCard = (screen: Mounted, id: string) => act(async () => {
  const { plans, onPick } = cards(screen);
  const plan = plans.candidates.find((c) => c.providerInstanceId === id)!;
  onPick({ providerInstanceId: id, model: plan.recommendedModel, effort: plan.recommendedEffort });
});
const notes = (screen: Mounted) => screen.markup().match(/data-plan-list-note[^>]*>([^<]*)</g)?.map((m) => m.slice(m.indexOf('>') + 1, -1).replaceAll('&#x27;', "'")) ?? [];

describe('the tidying plan in Settings', () => {
  it('asks with the sentence, the cards and the button of setup, and picks no plan for the person', async () => {
    const { screen } = await open();
    const html = screen.markup();
    expect(html).toContain(TIDYING_ASK);
    expect(html).toContain(TIDYING_DISCLOSURE.replaceAll("'", '&#x27;'));
    expect(html.split('Recommended')).toHaveLength(2);
    expect(html).not.toContain('In use now');
    expect(html).not.toContain('aria-checked="true"');
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ disabled: true, children: 'Pick a plan first' });
    expect(http.mock.calls).toEqual([['/api/automation/plans']]);
  });

  it('shows the plan in use as picked, with nothing to save', async () => {
    const { screen } = await open(listOf(), onCodex);
    expect(cards(screen).pick).toEqual({ providerInstanceId: 'codex-main', model: 'model-mini', effort: 'low' });
    expect(screen.markup()).toContain('In use now');
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
    expect(notes(screen)).toEqual([]);
  });

  it('saves another plan only when the button that names it is pressed, with the profile its list was read under', async () => {
    const { screen, set } = await open(listOf(), onCodex);
    expect(hasUnsentWork()).toBe(false);
    await pickCard(screen, 'claude-side');
    expect(onSave).not.toHaveBeenCalled();
    // So after an update the page does not load itself anew yet.
    expect(hasUnsentWork()).toBe(true);
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ disabled: false, children: 'Tidy with Claude' });
    await click(byAttr(screen.view(), 'data-save-plan'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ provider: 'claude-side', model: 'small-model', effort: null, profile: 'env-A', sorting: true, discovery: true });
    // Saved: it is the one in use, and there is nothing left to press.
    await set({ provider: 'claude-side', model: 'small-model', effort: null });
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
    expect(hasUnsentWork()).toBe(false);
    // A change made in another window shows as such, not as a pick to press here.
    await set(onCodex);
    expect(cards(screen).pick?.providerInstanceId).toBe('codex-main');
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
  });

  it('only checks finished runs on an older agreement after Turn on', async () => {
    const { screen, set } = await open(listOf(), { ...onCodex, discovery: false });
    expect(screen.markup()).toContain('It then reads the last message of each finished run.');
    expect(screen.markup()).not.toContain('It also reads');
    expect(screen.markup()).not.toContain('earlier messages for context');
    await click(byAttr(screen.view(), 'data-discover'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...onCodex, profile: 'env-A', discovery: true });
    await set({ discovery: true });
    expect(hasAttr(screen.view(), 'data-discover')).toBe(false);
    expect(screen.markup()).toContain(TIDYING_DISCLOSURE.replaceAll("'", '&#x27;'));
  });

  it('asks to search the connected tools only where one can be searched', async () => {
    const { screen, set } = await open(listOf(), { ...onCodex, discovery: true });
    expect([hasAttr(screen.view(), 'data-look'), screen.markup().includes('search the tools you connected')]).toEqual([false, false]);
    await set({ looking: false });
    expect(screen.markup()).toContain('your plan can also search the tools you connected');
    await click(byAttr(screen.view(), 'data-look'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...onCodex, profile: 'env-A', looking: true });
    await set({ looking: true });
    expect(hasAttr(screen.view(), 'data-look')).toBe(false);
    expect(screen.markup()).toContain('it can also search the tools you connected');
  });

  it('shows the full terms for a new pick even with an older agreement', async () => {
    const { screen } = await open(listOf(), { ...onCodex, sorting: false, discovery: false });
    expect(screen.markup()).not.toContain('It also reads');
    await pickCard(screen, 'claude-side');
    expect(screen.markup()).toContain(TIDYING_DISCLOSURE.replaceAll("'", '&#x27;'));
  });

  it('lets the plan in use sort the work too with one press, where that was never agreed to', async () => {
    const { screen, set } = await open(listOf(), { ...onCodex, sorting: false });
    // The plan is in use, so its card stays the picked one, with the sentence beside the button.
    expect(screen.markup()).toContain('In use now');
    expect(cards(screen).pick?.providerInstanceId).toBe('codex-main');
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ disabled: false, children: 'Let Codex sort your work too' });
    // Another plan is a pick like any other, and takes both at once.
    await pickCard(screen, 'claude-side');
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ children: 'Tidy with Claude' });
    await pickCard(screen, 'codex-main');
    await click(byAttr(screen.view(), 'data-save-plan'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...onCodex, profile: 'env-A', sorting: true });
    await set({ sorting: true });
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
  });

  it('says that a plan is saved where the button was, and not beside a pick that is not', async () => {
    const { screen } = await open(listOf(), onCodex, 'Plan saved');
    expect(screen.markup()).toMatch(/role="status" data-plan-saved.*Plan saved/s);
    await pickCard(screen, 'claude-side');
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ children: 'Tidy with Claude' });
    expect(screen.markup()).not.toContain('Plan saved');
  });

  it('offers a changed model of the plan in use the same way', async () => {
    const { screen } = await open(listOf(), onCodex);
    await act(async () => cards(screen).onPick({ providerInstanceId: 'codex-main', model: 'model-large', effort: 'medium' }));
    await click(byAttr(screen.view(), 'data-save-plan'));
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ provider: 'codex-main', model: 'model-large', effort: 'medium', profile: 'env-A', sorting: true, discovery: true });
  });

  it('shows a plan saved without a thinking level as it runs, and does not offer to change it', async () => {
    const { screen } = await open(listOf(), { ...onCodex, effort: null });
    expect(screen.markup()).toContain('Model Mini · Default effort');
    expect(screen.markup()).toContain('aria-checked="true"');
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
  });

  it('says so when no card shows the plan picked before', async () => {
    const gone = await open(listOf(), { provider: 'old-plan', model: 'model-mini' });
    expect(notes(gone.screen)).toEqual(['The plan you picked before is no longer in T3. Pick another one here.']);
    // It is no "Pick a plan first": a plan is recorded, and picking another one is a choice.
    expect(hasAttr(gone.screen.view(), 'data-save-plan')).toBe(false);

    const offline = 'T3 did not answer, so this list may be out of date. Press Check again in a moment.';
    const kept = await open(listOf({ notes: [offline] }), { provider: 'codex', model: 'gpt-mini' });
    expect(notes(kept.screen)).toEqual(['The plan you picked before stays. It is not in this list.', offline]);

    const model = await open(listOf(), { ...onCodex, model: 'model-old' });
    expect(notes(model.screen)).toEqual(['The model you picked on Codex is no longer in T3. Pick a plan here again.']);
    expect(model.screen.markup()).not.toContain('In use now');
    expect(model.screen.markup()).not.toContain('aria-checked="true"');

    const effort = await open(listOf(), { ...onCodex, effort: 'ultrathink' });
    expect(notes(effort.screen)).toEqual(['The effort you picked on Codex is not in this list. Pick the plan here again.']);
    expect(effort.screen.markup()).not.toContain('In use now');
    expect(effort.screen.markup()).not.toContain('aria-checked="true"');

    // A list T3 did not send just now proves nothing against the model or the effort.
    const oldModel = await open(listOf({ notes: [offline] }), { ...onCodex, model: 'model-old' });
    expect(notes(oldModel.screen)).toEqual(['The model you picked on Codex stays. It is not in this list.', offline]);
    const oldEffort = await open(listOf({ notes: [offline] }), { ...onCodex, effort: 'ultrathink' });
    expect(notes(oldEffort.screen)).toEqual(['The effort you picked on Codex stays. It is not in this list.', offline]);
  });

  const side = {
    providerInstanceId: 'side', displayName: 'Side Project', shortBadge: 'SP', accentColor: null, driver: 'codex',
    reason: 'T3 keeps this sign-in to itself.', advice: null,
  };

  it('names the plans that cannot tidy, and never calls the picked one gone when it is one of them', async () => {
    const onSide = { provider: 'side', model: 'model-mini' };
    const why = 'Tidying cannot use Side Project, the plan you picked. The reason is below.';
    const listed = await open(listOf({ leftOut: [side] }), onSide);
    expect(notes(listed.screen)).toEqual([why]);
    expect(listed.screen.markup()).toMatch(/role="radiogroup".*These plans cannot tidy.*Side Project.*T3 keeps this sign-in to itself\./s);
    expect(notes((await open(listOf({ candidates: [], leftOut: [side] }), onSide)).screen)).toEqual([why]);
    // Also in a list that T3 did not send just now: the reason is one that is known here.
    const offline = 'T3 did not answer, so this list may be out of date. Press Check again in a moment.';
    expect(notes((await open(listOf({ leftOut: [side], notes: [offline] }), onSide)).screen)).toEqual([why, offline]);
    // With no card either, and after a read that failed. The row stays, so "The reason is below" holds.
    const alone = (await open(listOf({ candidates: [], leftOut: [side], notes: [offline] }), onSide)).screen;
    const reason = /could not be read.*These plans cannot tidy.*Side Project.*T3 keeps this sign-in to itself\./s;
    expect(notes(alone)).toEqual([why]);
    expect(alone.markup()).toMatch(reason);
    http.mockRejectedValue(new Error('offline'));
    await click(byAttr(alone.view(), 'data-check-plans'));
    await settle();
    expect(notes(alone)).toEqual([why]);
    expect(alone.markup()).toMatch(reason);
    // The server's note on what tidying did names it already.
    const ran = 'Side Project cannot tidy, so tidying used Codex this time. It goes back once the saved plan can serve.';
    expect(notes((await open(listOf({ leftOut: [side] }), { ...onSide, providerNote: ran })).screen)).toEqual([ran]);
  });

  it('shows that it looks after a press on Check again, and then when it looked', async () => {
    vi.useFakeTimers();
    const { screen } = await open(listOf());
    const line = () => /data-plan-checked[^>]*>([^<]*)</.exec(screen.markup())![1];
    expect(line()).toBe('Last checked just now');
    await click(byAttr(screen.view(), 'data-check-plans'));
    await settle();
    expect(line()).toBe('Checking T3…');
    const again = byAttr(screen.view(), 'data-check-plans');
    expect(again).toMatchObject({ 'aria-disabled': true });
    await click(again);
    expect(http).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(line()).toBe('Last checked just now');
    expect(byAttr(screen.view(), 'data-check-plans')['aria-disabled']).toBeUndefined();
  });

  it('names the plan picked before when there is no list to show', async () => {
    const none = await open(listOf({ candidates: [] }), onCodex);
    expect(notes(none.screen)).toEqual(['The plan you picked before is no longer in T3.']);

    for (const plans of [listOf({ candidates: [], notes: ['T3 did not send its list of plans.'] }), null]) {
      const { screen } = await open(plans, onCodex);
      expect(notes(screen)).toEqual(['Tidying stays on the plan you picked before.']);
    }

    const never = await open(null);
    expect(notes(never.screen)).toEqual([]);
  });

  it('goes back to the plan in use when a pick is no longer in the list', async () => {
    const { screen } = await open(listOf(), onCodex);
    await pickCard(screen, 'claude-side');
    http.mockResolvedValue(answer(listOf({ candidates: [codex] })));
    await click(byAttr(screen.view(), 'data-check-plans'));
    await settle();
    expect(cards(screen).pick?.providerInstanceId).toBe('codex-main');
    expect(screen.markup()).toContain('aria-checked="true"');
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
  });

  it('drops a pick when Check again brings the list of another profile before the settings', async () => {
    const { screen, set } = await open(listOf(), onCodex);
    await pickCard(screen, 'claude-side');
    http.mockResolvedValue(answer(listOf({ profile: 'env-B' })));
    await click(byAttr(screen.view(), 'data-check-plans'));
    await settle();
    expect(cards(screen).pick).toBeNull();
    await set({ provider: '', model: '', effort: null, profile: 'env-B' });
    expect(cards(screen).pick).toBeNull();
    expect(byAttr(screen.view(), 'data-save-plan')).toMatchObject({ disabled: true });
  });

  it("puts the server's own note on what tidying did above the cards, in place of a guess", async () => {
    const note = 'The saved plan is no longer in T3, so tidying used Codex this time. It goes back once the saved plan can serve.';
    const { screen } = await open(listOf(), { provider: 'old-plan', model: 'model-mini', providerNote: note });
    expect(notes(screen)).toEqual([note]);
  });

  it('still says that no card shows the plan when the note is about something else', async () => {
    const full = 'Codex is out of room, so tidying used Claude this time. It goes back once the saved plan can serve.';
    const effort = await open(listOf(), { ...onCodex, effort: 'ultrathink', providerNote: full });
    expect(notes(effort.screen)).toEqual([full, 'The effort you picked on Codex is not in this list. Pick the plan here again.']);
    const none = 'None of your plans can tidy right now.';
    const gone = await open(listOf(), { provider: 'old-plan', model: 'model-mini', providerNote: none });
    expect(notes(gone.screen)).toEqual([none, 'The plan you picked before is no longer in T3. Pick another one here.']);
    // With the plan on a card, or a list that could not be read, the note stands alone.
    expect(notes((await open(listOf(), { ...onCodex, providerNote: full })).screen)).toEqual([full]);
    expect(notes((await open(null, { ...onCodex, providerNote: full })).screen)).toEqual([full]);
  });

  it('says once why tidying is paused', async () => {
    const why = 'T3 on this computer cannot be identified, so this device is offline.';
    const { screen } = await open(listOf({ candidates: [], notes: [why] }), { providerNote: `Tidying is paused. ${why}` });
    expect(notes(screen)).toEqual(['Tidying is paused.']);
    expect(byType(screen.view(), NoPlans).offer).toEqual({ kind: 'unread', why, leftOut: [] });
  });

  it('says why there is no plan to pick, and Check again asks T3 again and reads the settings too', async () => {
    const none = await open(listOf({ candidates: [] }));
    expect(byType(none.screen.view(), NoPlans).offer).toEqual({ kind: 'none', leftOut: [] });
    expect(hasAttr(none.screen.view(), 'data-save-plan')).toBe(false);
    http.mockResolvedValue(answer(listOf()));
    await click(byAttr(none.screen.view(), 'data-check-plans'));
    await settle();
    expect(http).toHaveBeenLastCalledWith('/api/automation/plans?fresh=1');
    expect(onReload).toHaveBeenCalledOnce();
    expect(none.screen.markup()).toContain('data-plan="codex-main"');

    const failed = await open(null);
    expect(byType(failed.screen.view(), NoPlans).offer).toEqual({ kind: 'unread', why: null, leftOut: [] });
  });

  it('says whose plans it needs where there is no T3, and reads them when the person comes back to the window with one', async () => {
    const come = async () => { await act(async () => { for (const back of [...(win.listeners.get('focus') ?? [])]) back({}); }); await settle(); };
    const none = listOf({ candidates: [], profile: 'local', noT3: true });
    const { screen } = await open(none, { profile: 'local' });
    expect(byType(screen.view(), NoPlans).offer).toEqual({ kind: 'no_t3', leftOut: [] });
    const html = screen.markup();
    expect(html).toContain('No plan to pick yet');
    expect(html).toContain('on a plan that T3 on this computer has. A plan on another computer cannot do it.');
    expect(html).toContain('Last checked just now. T3 is not set up here yet.');
    expect(html).not.toMatch(/could not be read|did not answer/);
    expect(notes(screen)).toEqual([]);
    expect(hasAttr(screen.view(), 'data-save-plan')).toBe(false);
    await come();
    expect(http.mock.calls.map(([url]) => url)).toEqual(['/api/automation/plans', '/api/automation/plans?fresh=1']);
    http.mockResolvedValue(answer(listOf({ profile: 'local' })));
    await come();
    expect(screen.markup()).toContain('data-plan="codex-main"');
    // With plans on the page, looking at another window for a moment reads nothing again.
    await come();
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('keeps the cards when they cannot be read again, and says they may be out of date', async () => {
    const { screen } = await open(listOf(), onCodex);
    http.mockRejectedValue(new Error('offline'));
    await click(byAttr(screen.view(), 'data-check-plans'));
    await settle();
    expect(cards(screen).plans.candidates).toHaveLength(2);
    expect(notes(screen)).toEqual(['The list could not be read again, so it may be out of date. Press Check again in a moment.']);
  });

  it('reads the plans of another profile without the error of the read before', async () => {
    const { screen, set } = await open(null, onCodex);
    expect(byType(screen.view(), NoPlans).offer).toEqual({ kind: 'unread', why: null, leftOut: [] });
    http.mockReturnValue(new Promise(() => undefined));
    await set({ provider: '', model: '', effort: null, profile: 'env-B' });
    expect(screen.markup()).toContain('aria-label="Reading your plans"');
    expect(screen.markup()).not.toContain('could not be read');
  });

  it('drops the list and a pick from it when T3 moves to another profile', async () => {
    const { screen, set } = await open(listOf(), onCodex);
    await pickCard(screen, 'claude-side');
    http.mockResolvedValue(answer(listOf({ profile: 'env-B', candidates: [planWith({}, { providerInstanceId: 'other', displayName: 'Side Project' })] })));
    await set({ provider: '', model: '', effort: null, profile: 'env-B' });
    expect(http).toHaveBeenCalledTimes(2);
    expect(cards(screen).plans).toMatchObject({ profile: 'env-B', inUse: null });
    expect(cards(screen).pick).toBeNull();
    expect(onReload).not.toHaveBeenCalled();
  });

  it('reads the list again for a plan another window picked that it lacks, in place of calling it gone', async () => {
    const { screen, set } = await open(listOf(), onCodex);
    const added = planWith({}, { providerInstanceId: 'added', displayName: 'Added' });
    let arrive = (_: unknown) => {};
    http.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    await set({ provider: 'added', model: added.recommendedModel, effort: added.recommendedEffort });
    // Not called gone while the newer list is on its way.
    expect(notes(screen)).toEqual([]);
    http.mockResolvedValue(answer(listOf({ candidates: [codex, claude, added] })));
    await act(async () => arrive(answer(listOf({ candidates: [codex, claude, added] }))));
    await settle();
    expect(http.mock.calls).toEqual([['/api/automation/plans'], ['/api/automation/plans']]);
    expect(cards(screen).pick?.providerInstanceId).toBe('added');
    expect(notes(screen)).toEqual([]);

    // One that is gone is asked about once, not over and over.
    await set({ provider: 'old-plan', model: 'model-mini', effort: null });
    expect(http).toHaveBeenCalledTimes(3);
    expect(notes(screen)).toEqual(['The plan you picked before is no longer in T3. Pick another one here.']);
  });

  it('reads the settings again when the list already names another profile, and trusts the list until then', async () => {
    const inUse = { providerInstanceId: 'claude-side', model: 'small-model', effort: null };
    const { screen, set } = await open(listOf({ profile: 'env-B', inUse }), onCodex);
    expect(onReload).toHaveBeenCalledOnce();
    expect(cards(screen).pick).toEqual(inUse);
    await set({ provider: 'claude-side', model: 'small-model', effort: null, profile: 'env-B' });
    expect(http).toHaveBeenCalledOnce();
    expect(onReload).toHaveBeenCalledOnce();
  });
});
