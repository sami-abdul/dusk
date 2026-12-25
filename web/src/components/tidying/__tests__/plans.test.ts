import { describe, expect, it } from 'vitest';
import { defaultOnboardingPreferences, type MaintenanceModelCandidate, type TidyingPlans } from '@dusk/shared';
import { candidates, claudePick, codexPick, planWith } from '../../onboarding/__tests__/fixtures';
import {
  agreedPlan,
  cardPick,
  fitPick,
  heldOrder,
  pickModelText,
  planOnScreen,
  planRoom,
  recommendedPlan,
  roomAgain,
  waitingText,
  withRoomOf,
} from '../plans';

const [codex, claude] = candidates;
const plans = (list: MaintenanceModelCandidate[], patch: Partial<TidyingPlans> = {}): TidyingPlans =>
  ({ candidates: list, inUse: null, profile: 'env-A', notes: [], ...patch });
const named = (id: string, plan = codex): MaintenanceModelCandidate => ({ ...plan, providerInstanceId: id, displayName: id });

describe('what a card stands for', () => {
  it('starts on the model the server names, or on the model the plan runs now', () => {
    expect(cardPick(codex, null)).toEqual(codexPick);
    expect(cardPick(claude, null)).toEqual(claudePick);
    const now = { providerInstanceId: 'codex-main', model: 'model-large', effort: 'high' };
    expect(cardPick(codex, now)).toEqual(now);
    // Another plan's model says nothing about this one.
    expect(cardPick(claude, now)).toEqual(claudePick);
    // The model it ran is gone from the plan.
    expect(cardPick(codex, { ...now, model: 'retired-model' })).toEqual(codexPick);
  });

  it('keeps the thinking level a new model takes, and otherwise takes the one that model starts on', () => {
    expect(fitPick(codex, { ...codexPick, model: 'model-large', effort: 'medium' })).toMatchObject({ model: 'model-large', effort: 'medium' });
    expect(fitPick(codex, { ...codexPick, model: 'model-large' })).toMatchObject({ model: 'model-large', effort: 'medium' });
    expect(fitPick(claude, { ...claudePick, effort: 'high' })).toEqual(claudePick);
    expect(fitPick(codex, { ...codexPick, model: 'retired-model' })).toBeNull();
    expect(fitPick(codex, claudePick)).toBeNull();
    // Without a level, the plan's own program decides. That is a choice too, and stays one.
    expect(fitPick(codex, { ...codexPick, effort: null })).toEqual({ ...codexPick, effort: null });
  });

  it('names the model and its level in words', () => {
    expect(pickModelText(codex, codexPick)).toBe('Model Mini · Low effort');
    expect(pickModelText(claude, claudePick)).toBe('Small Model');
    expect(pickModelText(codex, { ...codexPick, effort: null })).toBe('Model Mini · Default effort');
    expect(pickModelText(codex, { ...codexPick, model: 'other', effort: 'odd' })).toBe('other · odd effort');
  });
});

describe('what the button would agree to', () => {
  it('is the picked plan under the profile it was listed in, only while the list offers exactly that', () => {
    expect(planOnScreen(plans([codex, claude]), codexPick)).toEqual({ plan: codex, consent: { plan: codexPick, profile: 'env-A', sorting: true, commsTurns: true } });
    expect(planOnScreen(plans([codex, claude]), null)).toBeNull();
    expect(planOnScreen(null, codexPick)).toBeNull();
    expect(planOnScreen(plans([claude]), codexPick)).toBeNull();
    expect(planOnScreen(plans([codex]), { ...codexPick, model: 'retired-model' })).toBeNull();
    // A level this model does not take is not what the card shows, so it is not agreed to.
    expect(planOnScreen(plans([codex]), { ...codexPick, effort: 'extreme' })).toBeNull();
  });

  it('counts a plan as agreed to only while the consent names it', () => {
    const prefs = defaultOnboardingPreferences();
    expect(agreedPlan(prefs)).toBeNull();
    expect(agreedPlan({ ...prefs, maintenanceModel: codexPick })).toBeNull();
    expect(agreedPlan({ ...prefs, maintenanceModel: codexPick, maintenanceConsent: { plan: claudePick, profile: 'env-A' } })).toBeNull();
    expect(agreedPlan({ ...prefs, maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } })).toEqual(codexPick);
  });
});

describe('the plan marked Recommended', () => {
  it('is the first in the order tidying tries them, while it can run and its room is known', () => {
    expect(recommendedPlan(plans([codex, claude]))).toBe('codex-main');
    // One plan leaves nothing to recommend.
    expect(recommendedPlan(plans([codex]))).toBeNull();
    expect(recommendedPlan(plans([]))).toBeNull();
    expect(recommendedPlan(plans([planWith({ headroomPct: null }), claude]))).toBeNull();
    expect(recommendedPlan(plans([planWith({ headroomPct: 0, exhausted: true, healthy: false }), claude]))).toBeNull();
  });
});

describe('the order of the cards', () => {
  it('holds while the plans are read again, with a new plan last', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => named(id));
    const ids = (list: MaintenanceModelCandidate[]) => list.map((plan) => plan.providerInstanceId);
    expect(ids(heldOrder([], [b, a]))).toEqual(['b', 'a']);
    expect(ids(heldOrder(['b', 'a'], [c, a, b]))).toEqual(['b', 'a', 'c']);
    expect(ids(heldOrder(['b', 'a'], [a]))).toEqual(['a']);
  });
});

describe('how much is left', () => {
  it('says it in words, with a bar only for a known number', () => {
    expect(planRoom(codex)).toEqual({ text: '82% left', pct: 82, tone: 'ok' });
    expect(planRoom(claude)).toEqual({ text: '12% left', pct: 12, tone: 'low' });
    expect(planRoom(planWith({ headroomPct: 0 }))).toEqual({ text: 'Less than 1% left', pct: 0, tone: 'low' });
    expect(planRoom(planWith({ headroomPct: 0, exhausted: true, healthy: false }))).toEqual({ text: 'Out of room', pct: 0, tone: 'none' });
    expect(planRoom(planWith({ headroomPct: 40, healthy: false, note: 'Signed out in T3' }))).toEqual({ text: 'Signed out in T3', pct: null, tone: 'none' });
    expect(planRoom(planWith({ headroomPct: null, healthy: false }))).toEqual({ text: 'Cannot run now', pct: null, tone: 'none' });
  });

  it('is that of the model on the card, which may be full while the plan is not', () => {
    const week = { ...codex.quota, headroomPct: 0, exhausted: true, healthy: false, oneModel: true };
    const plan = { ...codex, models: codex.models.map((m) => (m.id === 'model-large' ? { ...m, quota: week } : m)) };
    expect(planRoom(withRoomOf(plan, 'model-large'))).toEqual({ text: 'This model is out of room', pct: 0, tone: 'none' });
    expect(withRoomOf(plan, codexPick.model)).toBe(plan);
    expect(withRoomOf(plan, 'retired-model')).toBe(plan);
    // The plan itself is no other plan to use meanwhile.
    expect(waitingText(withRoomOf(plan, 'model-large'), [plan])).toBe('Tidying waits until it has room.');
    expect(waitingText(withRoomOf(plan, 'model-large'), [plan, claude])).toBe('Until it has room, tidying uses another of your plans.');
  });

  it('never calls a plan without numbers out of room', () => {
    expect(planRoom(planWith({ headroomPct: null, note: 'T3 needs usage access' }))).toEqual({ text: 'T3 needs usage access', pct: null, tone: 'unknown' });
    expect(planRoom(planWith({ headroomPct: null }))).toEqual({ text: 'Room not known', pct: null, tone: 'unknown' });
  });

  it('says when a plan that is out of room has room again, and nothing once that time has passed', () => {
    const now = Date.parse('2026-12-21T09:00:00.000Z');
    const full = (resetsAt: string | null) => planWith({ headroomPct: 0, exhausted: true, healthy: false, resetsAt });
    expect(roomAgain(full('2026-12-21T11:30:00.000Z'), now)).toMatch(/^Room again 21 Dec, \d{1,2}:\d{2}/);
    expect(roomAgain(full('2026-12-21T08:30:00.000Z'), now)).toBeNull();
    expect(roomAgain(full(null), now)).toBeNull();
    expect(roomAgain(planWith({ resetsAt: '2026-12-21T11:30:00.000Z' }), now)).toBeNull();
  });
});

describe('a picked plan that cannot run now', () => {
  const blocked = (quota: Partial<MaintenanceModelCandidate['quota']>) => planWith({ headroomPct: null, healthy: false, ...quota });

  it('says another plan runs tidying until then, and what ends the wait', () => {
    expect(waitingText(codex, [codex])).toBeNull();
    const signedOut = blocked({ note: 'Signed out in T3' });
    expect(waitingText(signedOut, [signedOut, claude])).toBe('Until you sign in to it in T3, tidying uses another of your plans.');
    const off = blocked({ note: 'Turned off in T3' });
    expect(waitingText(off, [off, claude])).toBe('Until you turn it on in T3, tidying uses another of your plans.');
    const failing = blocked({ note: 'T3 reports an error' });
    expect(waitingText(failing, [failing, claude])).toBe('Until T3 can use it, tidying uses another of your plans.');
  });

  it('says tidying waits only when no plan can run', () => {
    const full = blocked({ headroomPct: 0, exhausted: true });
    expect(waitingText(full, [full])).toBe('Tidying waits until it has room.');
    const other = { ...claude, quota: { ...claude.quota, healthy: false } };
    expect(waitingText(full, [full, other])).toBe('Tidying waits until it has room.');
    // Only the model picked there before is full. Tidying would start with another one.
    const ready = { ...other, models: other.models.map((m) => (m.id === other.recommendedModel ? { ...m, quota: claude.quota } : m)) };
    expect(waitingText(full, [full, ready])).toBe('Until it has room, tidying uses another of your plans.');
  });
});
