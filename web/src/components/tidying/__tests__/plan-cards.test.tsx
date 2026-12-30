import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaintenanceModelCandidate, MaintenanceModelConfig, TidyingPlans } from '@dusk/shared';
import { candidates, claudePick, codexPick, planWith } from '../../onboarding/__tests__/fixtures';
import { byAttr, click, findAll, hasAttr, mount, stubWindow, type, unmountAll, type Mounted, type Props } from '../../onboarding/__tests__/harness';
import { PlanCards } from '../PlanCards';

const [codex, claude] = candidates;
const full = planWith({ headroomPct: 0, exhausted: true, healthy: false }, { providerInstanceId: 'full', displayName: 'Side Project' });
const signedOut = planWith({ headroomPct: null, healthy: false, note: 'Signed out in T3' }, { providerInstanceId: 'out', displayName: 'Spare Plan', status: 'signed_out' });
const onPick = vi.fn<(pick: MaintenanceModelConfig) => void>();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
});

afterEach(async () => {
  await unmountAll();
  onPick.mockReset();
  vi.unstubAllGlobals();
});

/** The cards with the pick held in state, the way setup and Settings hold it. */
async function cards(
  list: MaintenanceModelCandidate[] = [codex, claude],
  start: MaintenanceModelConfig | null = null,
  patch: Partial<TidyingPlans> = {},
  disabled = false
) {
  const box: {
    pick: MaintenanceModelConfig | null;
    show: (next: MaintenanceModelCandidate[]) => void;
    /** A pick that comes from another window. */
    save: (next: MaintenanceModelConfig) => void;
  } = { pick: start, show: () => undefined, save: () => undefined };
  const screen = await mount(() => {
    const [pick, setPick] = useState(start);
    const [shown, setShown] = useState(list);
    box.pick = pick;
    box.show = setShown;
    box.save = setPick;
    const plans: TidyingPlans = { candidates: shown, inUse: null, profile: 'env-A', notes: [], ...patch };
    return PlanCards({ plans, pick, labelledBy: 'ask', disabled, onPick: (next) => { onPick(next); setPick(next); } });
  });
  return { screen, box };
}

const order = (screen: Mounted) => findAll(screen.view(), (el) => typeof el.props['data-plan'] === 'string').map((el) => el.props['data-plan']);
const card = (screen: Mounted, id: string) => byAttr(screen.view(), 'data-plan', id);
const checked = (screen: Mounted) =>
  findAll(screen.view(), (el) => el.props.role === 'radio' && el.props['aria-checked'] === true).map((el) => el.props['data-plan']);

/** An arrow key on the card with this id. */
async function arrow(screen: Mounted, name: string, on: string | null) {
  const group = findAll(screen.view(), (el) => el.props.role === 'radiogroup')[0].props as Props;
  let prevented = false;
  await act(async () => (group.onKeyDown as (e: unknown) => void)({
    key: name, target: { getAttribute: () => on }, preventDefault: () => { prevented = true; },
  }));
  return prevented;
}

describe('one card per plan', () => {
  it('neither labels nor recommends an unknown plan and never promises to move to it', async () => {
    const unknown = { ...claude, fixedPrice: undefined };
    const { screen } = await cards([unknown, full], { ...codexPick, providerInstanceId: 'full' });
    expect(screen.markup()).not.toContain('May be billed by use');
    expect(screen.markup()).not.toContain('Recommended');
    expect(screen.markup()).toContain('Tidying waits until it has room.');
    await arrow(screen, 'ArrowUp', 'full');
    expect(checked(screen)).toEqual(['claude-side']);
  });

  it('labels a plan that may charge by use, keeps it selectable and promises no automatic move', async () => {
    const cloud = { ...claude, fixedPrice: false };
    const { screen } = await cards([cloud, full], { ...codexPick, providerInstanceId: 'full' });
    expect(screen.markup()).toContain('May be billed by use');
    expect(screen.markup()).not.toContain('Recommended');
    expect(screen.markup()).toContain('Tidying waits until it has room.');
    expect(screen.markup()).not.toContain('tidying uses another of your plans');
    await arrow(screen, 'ArrowUp', 'full');
    expect(checked(screen)).toEqual(['claude-side']);
    expect(screen.markup()).not.toContain('Tidying waits');
  });

  it('shows the logo, the name, the model that would run, and how much is left in words and as a bar', async () => {
    const { screen } = await cards();
    const html = screen.markup();
    expect(html).toContain('data-provider-logo="codex"');
    expect(html).toContain('data-provider-logo="claudeAgent"');
    for (const text of ['Codex', 'Claude', 'Model Mini · Low effort', 'Small Model', '82% left', '12% left', 'width:82%', 'width:12%']) {
      expect(html).toContain(text);
    }
    // One plan is recommended, and none is in use before the person ever picked one.
    expect(html.split('Recommended')).toHaveLength(2);
    expect(html).not.toContain('In use now');
  });

  it('has nothing picked until the person picks, the plan in use included', async () => {
    const { screen } = await cards([codex, claude], null, { inUse: claudePick });
    expect(checked(screen)).toEqual([]);
    expect(screen.markup()).toContain('In use now');
    // Tab reaches the first card, and a change of model belongs to a picked one.
    expect(card(screen, 'codex-main').tabIndex).toBe(0);
    expect(card(screen, 'claude-side').tabIndex).toBe(-1);
    expect(hasAttr(screen.view(), 'data-plan-change')).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('picks the plan with the model it starts with, or the model it runs now', async () => {
    const { screen, box } = await cards();
    await click(card(screen, 'codex-main'));
    expect(box.pick).toEqual(codexPick);
    expect(checked(screen)).toEqual(['codex-main']);
    // Picking it again changes nothing.
    await click(card(screen, 'codex-main'));
    expect(onPick).toHaveBeenCalledTimes(1);

    const now = { ...codexPick, model: 'model-large', effort: 'high' };
    const used = await cards([codex, claude], null, { inUse: now });
    expect(used.screen.markup()).toContain('Model Large · High effort');
    await click(card(used.screen, 'codex-main'));
    expect(used.box.pick).toEqual(now);
  });

  it('keeps the cards where they are while the plans are read again', async () => {
    const { screen, box } = await cards([codex, claude]);
    await act(async () => box.show([full, claude, codex]));
    expect(order(screen)).toEqual(['codex-main', 'claude-side', 'full']);
  });
});

describe('a plan that cannot run now', () => {
  it('is listed with the reason, and takes neither a click nor an arrow key', async () => {
    const { screen, box } = await cards([codex, full, signedOut, claude]);
    const html = screen.markup();
    expect(html).toContain('Out of room');
    expect(html).toContain('Signed out in T3');
    for (const id of ['full', 'out']) {
      expect(byAttr(screen.view(), 'data-plan-card', id)['data-state']).toBe('blocked');
      expect(card(screen, id)['aria-disabled']).toBe(true);
      await click(card(screen, id));
    }
    expect(box.pick).toBeNull();
    // The arrows step over both, either way round.
    await arrow(screen, 'ArrowDown', 'codex-main');
    expect(box.pick).toEqual(claudePick);
    await arrow(screen, 'ArrowUp', 'claude-side');
    expect(box.pick).toEqual(codexPick);
    // From a blocked card that a click left focused, they reach the nearest one that can run.
    await arrow(screen, 'ArrowDown', 'out');
    expect(box.pick).toEqual(claudePick);
    await arrow(screen, 'ArrowUp', 'full');
    expect(box.pick).toEqual(codexPick);
  });

  it('is picked by its own button, which then says what happens until it can run', async () => {
    const { screen, box } = await cards([codex, full]);
    const focus = vi.fn();
    (card(screen, 'full').ref as (el: unknown) => void)({ focus });
    const anyway = byAttr(screen.view(), 'data-plan-anyway', 'full');
    expect(anyway['aria-label']).toBe('Pick Side Project anyway');
    await click(anyway);
    expect(box.pick).toMatchObject({ providerInstanceId: 'full' });
    expect(checked(screen)).toEqual(['full']);
    expect(focus).toHaveBeenCalled();
    expect(hasAttr(screen.view(), 'data-plan-anyway')).toBe(false);
    expect(screen.markup()).toContain('Until it has room, tidying uses another of your plans.');
  });

  it('is still offered by its own button when no plan can run', async () => {
    const { screen } = await cards([full, signedOut]);
    expect(findAll(screen.view(), (el) => el.props['data-plan-anyway'] !== undefined)).toHaveLength(2);
    expect(await arrow(screen, 'ArrowDown', 'full')).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('the arrow keys', () => {
  it('move the pick between the cards and wrap, and leave the model lists alone', async () => {
    const { screen, box } = await cards();
    const focus = vi.fn();
    (card(screen, 'claude-side').ref as (el: unknown) => void)({ focus });
    expect(await arrow(screen, 'ArrowDown', 'codex-main')).toBe(true);
    expect(box.pick).toEqual(claudePick);
    expect(focus).toHaveBeenCalledTimes(1);
    await arrow(screen, 'ArrowRight', 'claude-side');
    expect(box.pick).toEqual(codexPick);
    // A select sends its arrows here too: they are not for the cards.
    expect(await arrow(screen, 'ArrowDown', null)).toBe(false);
    expect(await arrow(screen, 'Home', 'codex-main')).toBe(false);
    expect(box.pick).toEqual(codexPick);
  });
});

describe('a picked card', () => {
  it('comes into view whole, and the page stays put for the pick it opened with and for a new list', async () => {
    const { screen, box } = await cards([codex, full], codexPick);
    const scroll = vi.fn();
    // The harness has no page, so the card's element is handed over the way React would.
    for (const id of [codex.providerInstanceId, 'full']) (card(screen, id).ref as (el: unknown) => void)({ focus() {}, parentElement: { scrollIntoView: () => scroll(id) } });
    await act(async () => box.show([{ ...codex }, full]));
    expect(scroll).not.toHaveBeenCalled();
    await click(byAttr(screen.view(), 'data-plan-anyway', 'full'));
    expect(scroll.mock.calls).toEqual([['full']]);
    await act(async () => box.show([codex, { ...full }]));
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('comes into view whole as its lists open and as its model changes, and stays where it is as they close', async () => {
    const { screen } = await cards([codex, claude], codexPick);
    const scroll = vi.fn();
    (card(screen, codex.providerInstanceId).ref as (el: unknown) => void)({ focus() {}, parentElement: { scrollIntoView: scroll } });
    await click(byAttr(screen.view(), 'data-plan-change'));
    expect(scroll.mock.calls).toEqual([[{ block: 'nearest' }]]);
    // Another model can bring a list of levels, or a note that it is out of room.
    await type(byAttr(screen.view(), 'data-plan-model-select'), 'model-large');
    expect(scroll).toHaveBeenCalledTimes(2);
    await click(byAttr(screen.view(), 'data-plan-change'));
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it('stays where it is for a new list and for a model saved elsewhere, also while its lists are open', async () => {
    const { screen, box } = await cards([codex, claude], codexPick);
    const scroll = vi.fn();
    (card(screen, codex.providerInstanceId).ref as (el: unknown) => void)({ focus() {}, parentElement: { scrollIntoView: scroll } });
    await click(byAttr(screen.view(), 'data-plan-change'));
    expect(scroll).toHaveBeenCalledTimes(1);
    // A reading that misses the plan once, and the next one that has it again.
    await act(async () => box.show([claude]));
    await act(async () => box.show([codex, claude]));
    await act(async () => box.save({ ...codexPick, model: 'model-large', effort: 'medium' }));
    expect(screen.markup()).toContain('Model Large');
    expect(hasAttr(screen.view(), 'data-plan-model-select')).toBe(true);
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe('Change model', () => {
  it('opens the model and its effort for the picked plan, and keeps a level the new model takes', async () => {
    const { screen, box } = await cards();
    await click(card(screen, 'codex-main'));
    expect(hasAttr(screen.view(), 'data-plan-model-select')).toBe(false);
    await click(byAttr(screen.view(), 'data-plan-change'));
    await type(byAttr(screen.view(), 'data-plan-model-select'), 'model-large');
    // Model Large takes no low effort, so it gets the level it starts on.
    expect(box.pick).toEqual({ providerInstanceId: 'codex-main', model: 'model-large', effort: 'medium' });
    await type(byAttr(screen.view(), 'data-plan-effort-select'), 'high');
    expect(box.pick).toMatchObject({ model: 'model-large', effort: 'high' });
    expect(screen.markup()).toContain('Model Large · High effort');
    // Another card closes it.
    await click(card(screen, 'claude-side'));
    expect(hasAttr(screen.view(), 'data-plan-model-select')).toBe(false);
  });

  it('is not there for a plan with one model and no levels, and names the effort when that is all there is', async () => {
    const { screen } = await cards();
    await click(card(screen, 'claude-side'));
    expect(hasAttr(screen.view(), 'data-plan-change')).toBe(false);
    const single = { ...codex, models: codex.models.slice(0, 1) };
    const one = await cards([single], codexPick);
    expect(one.screen.markup()).toContain('Change effort');
    await click(byAttr(one.screen.view(), 'data-plan-change'));
    expect(hasAttr(one.screen.view(), 'data-plan-model-select')).toBe(false);
    expect(hasAttr(one.screen.view(), 'data-plan-effort-select')).toBe(true);
  });
});

describe('a plan with one model whose own week is full', () => {
  const week = { ...codex.quota, headroomPct: 0, exhausted: true, healthy: false, oneModel: true };
  const plan = { ...codex, models: codex.models.map((m) => (m.id === 'model-large' ? { ...m, quota: week } : m)) };

  it('has room until that model is picked under Change model, and has it again with another one', async () => {
    const { screen, box } = await cards([plan, claude]);
    expect(screen.markup()).toContain('82% left');
    expect(screen.markup()).toContain('Recommended');
    await click(card(screen, 'codex-main'));
    await click(byAttr(screen.view(), 'data-plan-change'));
    await type(byAttr(screen.view(), 'data-plan-model-select'), 'model-large');
    expect(box.pick).toMatchObject({ model: 'model-large' });
    expect(screen.markup()).toContain('This model is out of room');
    expect(screen.markup()).toContain('Until it has room, tidying uses another of your plans.');
    expect(screen.markup()).not.toMatch(/82% left|Recommended/);
    await type(byAttr(screen.view(), 'data-plan-model-select'), codexPick.model);
    expect(screen.markup()).toContain('82% left');
    expect(screen.markup()).not.toContain('out of room');
  });

  it('says so on the card of the plan in use, also when the list was read before that pick', async () => {
    const inUse = { ...codexPick, model: 'model-large', effort: 'high' };
    const { screen } = await cards([plan, claude], inUse, { inUse });
    expect(screen.markup()).toContain('Model Large · High effort');
    expect(screen.markup()).toContain('This model is out of room');
    expect(checked(screen)).toEqual(['codex-main']);
  });
});

describe('a plan saved without a thinking level', () => {
  it('shows as it runs, and takes a level or another model from there', async () => {
    const { screen, box } = await cards([codex, claude], { ...codexPick, effort: null });
    expect(checked(screen)).toEqual(['codex-main']);
    expect(screen.markup()).toContain('Model Mini · Default effort');
    await click(byAttr(screen.view(), 'data-plan-change'));
    expect(byAttr(screen.view(), 'data-plan-effort-select').value).toBe('');
    expect(screen.markup()).toContain('<option value="" selected="">Default</option>');
    await type(byAttr(screen.view(), 'data-plan-effort-select'), 'medium');
    expect(box.pick).toEqual({ ...codexPick, effort: 'medium' });
    expect(screen.markup()).not.toContain('>Default</option>');

    // Tidying runs without a level now, so there is a way back to that.
    const inUse = { ...codexPick, effort: null };
    const back = await cards([codex, claude], inUse, { inUse });
    await click(byAttr(back.screen.view(), 'data-plan-change'));
    await type(byAttr(back.screen.view(), 'data-plan-effort-select'), 'medium');
    await type(byAttr(back.screen.view(), 'data-plan-effort-select'), '');
    expect(back.box.pick).toEqual(inUse);

    // Another model starts at its own level, not at one nobody picked.
    const other = await cards([codex, claude], { ...codexPick, effort: null });
    await click(byAttr(other.screen.view(), 'data-plan-change'));
    await type(byAttr(other.screen.view(), 'data-plan-model-select'), 'model-large');
    expect(other.box.pick).toEqual({ providerInstanceId: 'codex-main', model: 'model-large', effort: 'medium' });
  });
});

describe('a plan with a single thinking level', () => {
  const single = { ...codex, models: [{ ...codex.models[0], efforts: [codex.models[0].efforts[0]] }] };

  it('can go from no level to that one and back', async () => {
    const inUse = { ...codexPick, effort: null };
    const { screen, box } = await cards([single, claude], inUse, { inUse });
    await click(byAttr(screen.view(), 'data-plan-change'));
    await type(byAttr(screen.view(), 'data-plan-effort-select'), 'low');
    expect(box.pick).toEqual(codexPick);
    await type(byAttr(screen.view(), 'data-plan-effort-select'), '');
    expect(box.pick).toEqual(inUse);
  });

  it('has nothing to change when it runs at that level', async () => {
    const { screen } = await cards([single, claude], codexPick, { inUse: codexPick });
    expect(findAll(screen.view(), (el) => 'data-plan-change' in el.props)).toEqual([]);
  });
});

describe('while a pick is saved', () => {
  it('takes no other pick', async () => {
    const { screen } = await cards([codex, claude, full], codexPick, {}, true);
    await (card(screen, 'claude-side').onClick as () => void)();
    await arrow(screen, 'ArrowDown', 'codex-main');
    expect(byAttr(screen.view(), 'data-plan-change').disabled).toBe(true);
    expect(byAttr(screen.view(), 'data-plan-anyway').disabled).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });
});
