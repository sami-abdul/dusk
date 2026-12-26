import { isDeepStrictEqual } from 'node:util';
import type { MaintenanceModelConfig } from '@dusk/shared/types';
import { t3ProfileProblem } from '../../config.js';
import { INTERRUPTED, runStructuredLlm, UNREADABLE } from '../../services/automation-llm.js';
import { planProblem } from '../../services/automation.js';
import type { MaintenancePlanner } from '../../services/maintenance-plans.js';
import type { SortingPlan } from '../../services/sorting-plan.js';
import type { RuntimeConfig } from '../../types.js';
import type { Ask, WhyNot } from './plan.js';
import type { Sorter } from './planning.js';

export interface PlanAsking {
  config: Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>;
  /** What `sortingPlan` says. It is asked again right before each send, since any window can change it. */
  sorter: () => SortingPlan;
  planner: Pick<MaintenancePlanner, 'candidates'>;
  /** Hears the name of the plan as soon as the question goes out to it. */
  retry?: boolean;
  onAsk?: (plan: string) => void;
  /** Whether the question may still go out as it was made. It is asked right before each send too. */
  isCurrent?: () => boolean;
  run?: typeof runStructuredLlm;
}

/** So often the person can pick another plan while Dusk prepares a question. More is no person. */
const PICKS = 3;
/** What a page calls a plan whose name T3 did not tell. */
const UNNAMED = 'Your plan';

/** Why nobody was asked. */
function unasked(why: Extract<SortingPlan, { plan: null }>['why'], config: PlanAsking['config']): WhyNot {
  if (why === 'no_t3') return { reason: why, note: 'There is no T3 on this computer, so no plan sorts your work.' };
  if (why === 'no_plan') return { reason: why, note: 'No plan is picked to sort your work.' };
  if (why === 'not_agreed') return { reason: why, note: 'Your plan sorts your work as soon as you agree to it in Settings.' };
  const problem = t3ProfileProblem(config);
  return { reason: why, note: problem ? `Tidying is paused. ${problem}` : 'Tidying is off, so no plan sorts your work.' };
}

/**
 * The picked plan's name on screen, or why it cannot answer now. Its room is that of the picked model. Unlike tidying,
 * sorting never moves on to another plan: the person agreed that this one gets the names, and no other.
 */
async function ready(planner: PlanAsking['planner'], plan: MaintenanceModelConfig): Promise<{ name: string | null } | WhyNot> {
  const { candidates, leftOut, live } = await planner.candidates({ inUse: () => plan });
  const isPicked = ({ providerInstanceId }: { providerInstanceId: string }) => providerInstanceId === plan.providerInstanceId;
  // T3 has it, and its program cannot run here.
  const cannot = leftOut.find(isPicked);
  if (cannot) return { reason: 'no_plan', note: [`${cannot.displayName} cannot sort your work.`, cannot.reason, cannot.advice].filter(Boolean).join(' ') };
  const its = candidates.find(isPicked);
  // With no plan in sight T3 is silent, and that says nothing against the picked one. It may still answer.
  if (!candidates.length || (!its && !live)) return { name: null };
  if (!its) return { reason: 'no_plan', note: 'The plan you picked is no longer in T3. Pick another one.' };
  const { displayName: name, quota, models } = its;
  if (live && !models.some(({ id }) => id === plan.model)) return { reason: 'no_plan', note: `${name} no longer offers the model you picked. Pick another one.` };
  if (quota.healthy) return { name };
  return { reason: quota.exhausted && !quota.note ? 'no_room' : 'no_answer', note: `${name} ${planProblem(its, plan.providerInstanceId)}, so it did not sort your work.` };
}

/** What a run that failed says, with the plan's name in it when T3 told that. */
const unanswered = (error: string, name: string | null): WhyNot => ({ reason: 'no_answer', note: name === null ? error : error.replace(/\bthe plan\b/i, () => name) });

/**
 * Puts questions to the plan that the person let sort their work, one at a time. Each goes out once, and once more only
 * when the answer could not be read.
 */
export function askPickedPlan({ config, sorter, planner, onAsk, retry = true, isCurrent = () => true, run = runStructuredLlm }: PlanAsking): Ask {
  const ask: Ask = async (question, schema, validator, signal) => {
    for (let pick = 1; ; pick++) {
      const now = sorter();
      if (!now.plan) return { ok: false, ...unasked(now.why, config) };
      const its = await ready(planner, now.plan);
      if (signal?.aborted) return { ok: false, ...unanswered(INTERRUPTED, null) };
      if ('reason' in its) return { ok: false, ...its };
      const { providerInstanceId: provider, model, effort } = now.plan;
      const isSame = () => isDeepStrictEqual(sorter(), now);
      const mayGo = () => isSame() && isCurrent();
      const send = () => run(config, { provider, model, effort }, question, schema, validator, signal, () => (mayGo() ? null : INTERRUPTED));
      if (mayGo()) onAsk?.(its.name ?? UNNAMED);
      let said = await send();
      if (retry && !said.ok && said.error === UNREADABLE) said = await send();
      if (said.ok) return { ok: true, data: said.data, plan: its.name ?? UNNAMED };
      // Nothing went out when the person changed the plan in the last moment. Then the new one is asked, or none.
      if (!said.refused || isSame() || pick === PICKS) return { ok: false, ...unanswered(said.error, its.name) };
    }
  };
  let turn: Promise<unknown> = Promise.resolve();
  return (question, schema, validator, signal) => {
    const answer = turn.then(() => ask(question, schema, validator, signal));
    turn = answer.catch(() => undefined);
    return answer;
  };
}

/** Two T3 profiles can each have a plan of the same ID. */
const idOf = (profile: string, plan: MaintenanceModelConfig) => `${profile}/${plan.providerInstanceId}`;

/** The picked plan for whoever decides when to ask it. */
export const pickedSorter = ({ byItself, ...asking }: Omit<PlanAsking, 'onAsk' | 'isCurrent'> & Pick<Sorter, 'byItself'>): Sorter => ({
  byItself,
  picked: () => {
    const now = asking.sorter();
    return now.plan && idOf(now.profile, now.plan);
  },
  isPicked: (id) => {
    const now = asking.sorter();
    // A pick from before T3 named its profile goes to the one that it named.
    return now.plan !== null && [now.profile, 'local'].some((profile) => idOf(profile, now.plan) === id);
  },
  refusal: () => {
    const now = asking.sorter();
    return now.plan ? null : unasked(now.why, asking.config);
  },
  asking: (on) => askPickedPlan({ ...asking, ...on }),
});
