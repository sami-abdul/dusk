import {
  canStandIn,
  consentFor,
  samePlan,
  type LeftOutPlan,
  type MaintenanceConsent,
  type MaintenanceModelCandidate,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type TidyingPlans,
} from '@dusk/shared';
import { formatLocalTime } from '@/lib/api';

/** The rules behind the tidying plan cards, the same in setup and in Settings. */

/** Below this much room a plan still runs, but shows as low. Matches the server's planner. */
export const LOW_ROOM_PCT = 25;

/** What the list says when Dusk could not read it again. T3 not answering has its own words, from the server. */
export const LIST_NOT_READ_AGAIN = 'The list could not be read again, so it may be out of date. Press Check again in a moment.';

/** What there is to pick from, or why there is nothing. */
export type PlanOffer =
  | { kind: 'plans'; plans: TidyingPlans }
  /** T3 answered, and has no plan that can run tidying. `leftOut` are those it has, with the reason. */
  | { kind: 'none'; leftOut: LeftOutPlan[] }
  /** There is no T3 on this computer, and every plan is one of its. */
  | { kind: 'no_t3'; leftOut: LeftOutPlan[] }
  /** The plans could not be read. `why` is the server's own word on it, when it gave one. `leftOut` are those known all the same. */
  | { kind: 'unread'; why: string | null; leftOut: LeftOutPlan[] };

/** What the plans last read offer, null when none were read. `stale` says that the newest read failed. */
export function planOffer(plans: TidyingPlans | null, stale = false): PlanOffer {
  // A read that failed takes no card away.
  if (plans?.candidates.length) return { kind: 'plans', plans: stale ? { ...plans, notes: [LIST_NOT_READ_AGAIN] } : plans };
  const leftOut = plans?.leftOut ?? [];
  // That an earlier read found none says nothing once a later one failed.
  if (!plans || stale) return { kind: 'unread', why: null, leftOut };
  if (plans.noT3) return { kind: 'no_t3', leftOut };
  return plans.notes.length ? { kind: 'unread', why: plans.notes.join(' '), leftOut } : { kind: 'none', leftOut };
}

/** The row that says why this plan cannot tidy, when it has one. */
export function leftOutRow(offer: PlanOffer, id: string | undefined): LeftOutPlan | undefined {
  return (offer.kind === 'plans' ? offer.plans : offer).leftOut?.find((plan) => plan.providerInstanceId === id);
}

/**
 * The pick as this plan offers it now: the same model, with a thinking level that model takes. A pick
 * without a level leaves it to the plan's own program, which any model allows. Null when the pick
 * names another plan, or a model this one no longer has.
 */
export function fitPick(plan: MaintenanceModelCandidate, pick: MaintenanceModelConfig): MaintenanceModelConfig | null {
  const model = plan.providerInstanceId === pick.providerInstanceId && plan.models.find((m) => m.id === pick.model);
  if (!model) return null;
  const taken = pick.effort === null || model.efforts.some((e) => e.value === pick.effort);
  return { ...pick, effort: taken ? pick.effort : model.recommendedEffort };
}

/** What a card stands for before the person changes its model: the plan as it runs now, or the model it starts with. */
export function cardPick(plan: MaintenanceModelCandidate, inUse: MaintenanceModelConfig | null): MaintenanceModelConfig {
  return (inUse && fitPick(plan, inUse)) ?? {
    providerInstanceId: plan.providerInstanceId,
    model: plan.recommendedModel,
    effort: plan.recommendedEffort,
  };
}

/** The plan with the room of one of its models, which may have a week of its own. */
export function withRoomOf(plan: MaintenanceModelCandidate, model: string): MaintenanceModelCandidate {
  const quota = plan.models.find((m) => m.id === model)?.quota;
  return quota ? { ...plan, quota } : plan;
}

/** The model and thinking level in words, such as "Claude Opus 5.6 · Medium effort". */
export function pickModelText(plan: MaintenanceModelCandidate, pick: MaintenanceModelConfig): string {
  const model = plan.models.find((m) => m.id === pick.model);
  const effort = pick.effort
    ? model?.efforts.find((e) => e.value === pick.effort)?.label ?? pick.effort
    : model?.efforts.length ? 'Default' : null;
  return [model?.label ?? pick.model, effort && `${effort} effort`].filter(Boolean).join(' · ');
}

/**
 * The picked plan, only while the list on screen offers exactly that model and thinking level, with
 * the agreement that pressing the button would record: the plan and the T3 profile it was listed
 * under. Null means there is nothing to agree to.
 */
export function planOnScreen(
  plans: TidyingPlans | null,
  pick: MaintenanceModelConfig | null
): { plan: MaintenanceModelCandidate; consent: MaintenanceConsent } | null {
  const plan = pick && plans?.candidates.find((c) => c.providerInstanceId === pick.providerInstanceId);
  if (!plans || !plan || !samePlan(fitPick(plan, pick), pick)) return null;
  // Every page that offers a plan has the sentence on what sorting sends beside the button.
  return { plan, consent: { plan: pick, profile: plans.profile, sorting: true, discovery: true } };
}

/** The plan these choices agree to, or null while none is agreed to. */
export function agreedPlan(prefs: OnboardingPreferences): MaintenanceModelConfig | null {
  return consentFor(prefs.maintenanceConsent, prefs.maintenanceModel)?.plan ?? null;
}

/**
 * The plan marked Recommended: the first in the order tidying tries them. Only when there is a choice
 * to make, and only while that plan can run and its room is known.
 */
export function recommendedPlan(plans: TidyingPlans): string | null {
  const [best] = plans.candidates;
  return plans.candidates.length > 1 && canStandIn(best) && best.quota.headroomPct !== null ? best.providerInstanceId : null;
}

/**
 * The plans in the order their cards were first shown, with new ones after them. The page reads the
 * plans again on its own while T3 connects, and a card must not move under the pointer.
 */
export function heldOrder(shown: readonly string[], plans: readonly MaintenanceModelCandidate[]): MaintenanceModelCandidate[] {
  const at = (plan: MaintenanceModelCandidate) => {
    const index = shown.indexOf(plan.providerInstanceId);
    return index < 0 ? shown.length : index;
  };
  return [...plans].sort((a, b) => at(a) - at(b));
}

export interface PlanRoom {
  text: string;
  /** Room left as a share of the bar, or null when nobody knows it, and then there is no bar. */
  pct: number | null;
  tone: 'ok' | 'low' | 'none' | 'unknown';
}

/** Above the rows of the plans that tidying cannot use, below the cards of the ones it can. */
export const LEFT_OUT_TITLE = 'These plans cannot tidy';

/** How much is left, in words and for the bar. A plan without numbers is never called out of room. */
export function planRoom(plan: Pick<MaintenanceModelCandidate, 'quota'>): PlanRoom {
  const { quota } = plan;
  if (!quota.healthy && quota.note) return { text: quota.note, pct: null, tone: 'none' };
  if (quota.exhausted) return { text: quota.oneModel ? 'This model is out of room' : 'Out of room', pct: 0, tone: 'none' };
  if (!quota.healthy) return { text: 'Cannot run now', pct: null, tone: 'none' };
  if (quota.headroomPct === null) return { text: quota.note ?? 'Room not known', pct: null, tone: 'unknown' };
  const pct = Math.round(quota.headroomPct);
  const text = pct < 1 ? 'Less than 1% left' : `${quota.someLess ? 'Up to ' : ''}${pct}% left`;
  return { text, pct, tone: quota.headroomPct >= LOW_ROOM_PCT ? 'ok' : 'low' };
}

/** What "Up to" means there: T3 counts some models of the plan apart, such as Claude's week for one of them. */
export const SOME_LESS = 'Some of its models have less';

/** When a plan that is out of room has room again, on the viewer's own clock, or null when nobody said. */
export function roomAgain(plan: Pick<MaintenanceModelCandidate, 'quota'>, nowMs = Date.now()): string | null {
  const { exhausted, resetsAt } = plan.quota;
  return exhausted && resetsAt && Date.parse(resetsAt) > nowMs ? `Room again ${formatLocalTime(resetsAt)}` : null;
}

/** What tidying does while the picked plan cannot run, and until when. `covered` says that another plan can. */
export function untilItRuns({ quota }: Pick<MaintenanceModelCandidate, 'quota'>, covered: boolean): string {
  const until = quota.note === 'Signed out in T3' ? 'you sign in to it in T3'
    : quota.note === 'Turned off in T3' ? 'you turn it on in T3'
    : quota.exhausted ? 'it has room'
    : 'T3 can use it';
  return covered ? `Until ${until}, tidying uses another of your plans.` : `Tidying waits until ${until}.`;
}

/** What happens when a plan that cannot run now is the one picked. The others then run on the model they start with. */
export function waitingText(plan: MaintenanceModelCandidate, plans: readonly MaintenanceModelCandidate[]): string | null {
  return plan.quota.healthy ? null : untilItRuns(plan, plans.some((other) =>
    other.providerInstanceId !== plan.providerInstanceId && canStandIn(withRoomOf(other, other.recommendedModel))));
}
