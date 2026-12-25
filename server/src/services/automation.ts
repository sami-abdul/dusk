import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import { withoutT3 } from '../adapters/t3-install.js';
import { fallbackWorkspaceId, t3ProfileOnDisk, t3ProfileProblem } from '../config.js';
import { classifyStoredCommsItem, countsAsUserAnswer, isTeammate } from '../collectors/comms.js';
import type { Store } from '../db.js';
import type {
  AutomationRunRecord, AutomationSettingsState, AutomationTaskConfig, CardStateSnapshot, CommsItem, CommsMessage,
  HealthCheck, InboxCard, RuntimeConfig, TidyingHold, TidyingOutcome,
} from '../types.js';
import { alertKind, isOwnTool, passesByItself, PICK_PLAN, type AlertFix, type AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import {
  MESSAGES_PART, SETTINGS_AUTOMATION_TAB, TIDYING_DISCLOSURE,
  type AutomationSuggestedPlan, type MaintenanceModelCandidate, type MaintenanceModelConfig, type PlanProblem,
} from '@dusk/shared/types';
import { hasWhatsAppMedia, isWhatsAppMacConversation } from '@dusk/shared/whatsapp';
import type { AboutDeps } from '../comms/about.js';
import { namesOf } from '../comms/own-messages.js';
import { summarizeWhoWaits } from '../comms/summaries.js';
import { isHidden } from '../contexts/service.js';
import type { MessagesPlan, ReadOutcome } from '../workstreams/messages/reading.js';
import { alertCard, resolveRecoveredHealth, type AlertCard } from './alert-cards.js';
import type { NotAsked } from './ask-at-once.js';
import {
  arrayOf, EFFORT_PATTERN, INTERRUPTED, NO_ANSWER, NOT_STARTED, objectSchema, prompt, questionSize, runStructuredLlm, stringSchema,
  UNREADABLE, withoutLinksAndKeys, type LlmResult, type SendCheck,
} from './automation-llm.js';
import { canSafelySupersede, eligibleCard, groupedCards, putAway, reconcileCards } from './card-dedup.js';
import { candidateChoice, rankPlans, type MaintenancePlanner } from './maintenance-plans.js';

const SETTINGS_KEY = 'automation_settings';
/**
 * The newest plan the person picked, through Settings or setup, and the T3 profile it was picked
 * under. A saved plan that does not match it was saved by an earlier build on its own and loads as no
 * plan, so the person is asked. This record and the plan in the settings are all an earlier build
 * reads, so both go on naming the newest pick.
 */
const CHOSEN_KEY = 'automation_plan_chosen';
/** The plan picked under each T3 profile. A pick counts only on the profile it was made under, bound or not. */
const PICKS_KEY = 'automation_plan_picks';
/** The plan the person let sort their work, by T3 profile. It is a record of its own, since an earlier build rewrites the picks. */
const SORTING_KEY = 'automation_plan_sorting';

const profileOnDisk = t3ProfileOnDisk;

type Plan = Pick<AutomationSettingsState, 'provider' | 'model' | 'effort'>;
/** The pick a run starts from, and the T3 profile it was read under. */
type Basis = Plan & { profile: string };
const NO_PLAN: Readonly<Plan> = { provider: '', model: '', effort: null };
const STOPPED_CHANGED = 'The plan changed during this run, so tidying stopped. The next run uses the new plan.';
const STOPPED_GONE = 'Something in this batch changed or was removed during the run, so it was not sent.';
/** The Needs You card raised when no subscription can run tidying. */
export const PLAN_CARD_ID = 'auto-health:maintenance-plan';
/** The Needs You card that asks the person to pick a plan while none is saved. */
export const PICK_CARD_ID = 'auto-health:pick-tidying-plan';
/**
 * Settings' note while tidying waits for the person's pick. The Needs You card says it too. It speaks of tidying
 * alone: a plan agreed to in a setup that is still open sorts the person's work already.
 */
export const WAITING_NOTE = 'Tidying waits for you to pick a plan. It sends nothing until you do.';
const NONE_CAN = 'None of your plans can tidy right now';
/** Settings' note while no plan can serve. */
export const NONE_NOTE = `${NONE_CAN}. ${BRAND.name} shows a card in Needs You until one can.`;
const NO_PICK = 'The plan was no longer picked, so nothing more was sent to a model.';
const PUT_RIGHT = 'Fix one of them in T3, or wait until one has room again.';
const STOPPED_SHORT = `${BRAND.name} stopped during this run.`;
/** A run that takes longer than this is shown in every window. */
const SHOWN_AFTER_MS = 300;
const THREW = 'It stopped with an error. The next run tries again.';

/** Sentences one after the other. An empty one is left out. */
const joined = (...said: (string | null)[]) => said.filter(Boolean).join(' ');
const some = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const cleared = (count: number, one: string) => (count ? `Cleared ${some(count, one)}.` : `No ${one}s to clear.`);
/** What a run did, as Settings lists it. */
const asksCleared = (count: number) => cleared(count, 'old ask');
const conversationsCleared = (count: number) => cleared(count, 'answered conversation');
function toolCards(added: number, closed: number): string {
  return joined(
    added ? `Added ${some(added, 'card')} about your tools and sign-ins.` : null,
    closed ? `Closed ${some(closed, 'card')} about what works again.` : null,
  ) || 'Nothing new with your tools and sign-ins.';
}

/** What earlier versions stored, and what is said now. The name of the product is in none of them, since it may change. */
const OLD_WORDS: readonly (readonly [string, string])[] = [
  ['Tidying waits for you to pick a plan. Nothing is sent to a model until you do.', WAITING_NOTE],
  ['Tidying waits for you to pick a plan. Until then only the fixed rules run, and nothing is sent to a model.', WAITING_NOTE],
  ['Tidying waits for you to pick a T3 plan. Until you do, only the fixed rules run and nothing is sent to a model.', WAITING_NOTE],
  ['No T3 subscription can tidy right now, so only the fixed rules run.', `${NONE_CAN}.`],
  ['shows a card in Needs You until a plan can.', 'shows a card in Needs You until one can.'],
  ['No T3 subscription can run background tidying', NONE_CAN],
  ['No T3 subscription on this machine can run background tidying', NONE_CAN],
  [' The fixed rules still run.', ''],
  ['Sign in to a subscription in T3 or wait for its room to come back.', PUT_RIGHT],
  ['Give tidying a subscription', 'Give tidying a plan'],
  ['No plan is picked for this T3 profile, so only the fixed rules ran.', NO_PICK],
  ['The automation provider failed or timed out.', NO_ANSWER],
  ['The model returned an invalid structured response.', UNREADABLE],
  ['The selected automation provider is unavailable or unsupported.', NOT_STARTED],
  ['Automation was interrupted.', INTERRUPTED],
  ['Tidying was interrupted.', INTERRUPTED],
  ['Pick another subscription.', 'Pick another plan.'],
  ['Reconcile open cards', 'Clear old asks'],
  ['Reconcile comms waiting list', 'Clear answered conversations'],
  ['Triage degraded health checks', 'Watch tools and sign-ins'],
  ['The server stopped during this run.', STOPPED_SHORT],
  ['The task could not finish.', THREW],
  ['Open Settings, then Automation & Rules,', `Open Settings, then ${SETTINGS_AUTOMATION_TAB},`],
];
/** The same for results with a count. */
const OLD_COUNTS: readonly (readonly [RegExp, (first: number, second: number) => string])[] = [
  [/Closed (\d+) superseded or resolved cards\./, asksCleared],
  [/Cleared (\d+) conversations from the reply queue\./, conversationsCleared],
  [/Filed (\d+) urgent alerts\. Resolved (\d+) recovered alerts\./, toolCards],
];
/** The same for what a run said with its name in it. The name is in today's words by then. */
const OLD_NAMED: readonly (readonly [RegExp, string])[] = [
  [/^(Clear old asks|Clear answered conversations|Watch tools and sign-ins|Summarize who waits) is already running\.$/, '“$1” is running already.'],
  [/^(Clear old asks|Clear answered conversations|Watch tools and sign-ins|Summarize who waits) failed\.$/, '“$1” did not finish.'],
];
/**
 * A run that `failed`, or that goes on to say why it stopped, looked through a part only. A count of zero is
 * left out there, as a run leaves it out now: it does not mean that there was nothing to do.
 */
function inTodaysWords(text: string, failed = false): string {
  let said = text;
  for (const [was, now] of OLD_WORDS) said = said.replace(was, now);
  for (const [was, now] of OLD_COUNTS) {
    const stopped = failed || said.replace(was, '').trim() !== '';
    said = said.replace(was, (all, first, second) => (stopped && !/[1-9]/.test(all) ? '' : now(Number(first), Number(second))));
  }
  for (const [was, now] of OLD_NAMED) said = said.replace(was, now);
  return said;
}
/** The same for a value that was read back and may be anything. */
const storedWords = (value: unknown, failed = false) => (typeof value === 'string' ? inTodaysWords(value, failed).trim() || null : null);
const PAUSED = 'Tidying is paused. ';

/** Whether a settings change sets the plan: its provider, model or effort, or clears it. */
export function touchesPlan(patch: { provider?: unknown; model?: unknown; effort?: unknown }): boolean {
  return patch.provider !== undefined || patch.model !== undefined || patch.effort !== undefined;
}

/** A pick named a T3 profile other than the one on disk now, so it was not saved. */
export class PickProfileChangedError extends Error {
  constructor() {
    super('T3 switched to another profile since this page listed its plans, so that pick was not saved. Settings now shows the plans of the profile T3 uses, so pick again.');
    this.name = 'PickProfileChangedError';
  }
}

/** What says where a text belongs. */
type Row = { workspace: string; groupId?: string | null };

interface TaskContext {
  store: Store;
  config: RuntimeConfig;
  settings: AutomationSettingsState;
  /** The plan of this run, as the person knows it from T3. */
  planName: string;
  signal: AbortSignal;
  /** Why no model call may go out now, or null. Checked before each batch and right before it starts. */
  permit: SendCheck;
  /** A person pressed for this run. */
  byHand: boolean;
  /** The plan of this run is the one that the person picked, and not one that takes its place this time. */
  isPicked: boolean;
  comms?: AboutDeps;
  workMessages?: { readByPlan: (plan: MessagesPlan) => Promise<ReadOutcome> };
  /**
   * Which rows a plan may read now: those of a workspace in the person's settings that stand in no group they hid.
   * The fixed rules read all. Ask before a row is read, because that brings its group up to date.
   */
  mayRead: () => (row: Row) => boolean;
  /** The cards that this run closed. They are kept here, so they are known also when the rest of a part fails. */
  closed: CardStateSnapshot[];
}

/** `did` is empty when there was nothing to do, and `stopped` says why a part went no further, though nothing failed. */
type TaskResult = { summary: string; did?: string; stopped?: string; error?: string };
/** How a part ended. One that stopped early cannot say that there was `nothing` to do. */
const ended = (did: string, nothing: string, stopped = ''): TaskResult =>
  ({ summary: joined(did || (stopped ? '' : nothing), stopped), did, stopped });

type Hold = Exclude<TidyingHold, 'parts'>;
/** What the parts wait for that do nothing without a plan. The others have fixed rules, which need none. */
const WAITS: Record<string, Record<Hold, string>> = {
  summarize_comms: {
    pause: 'Tidying is paused, so no summaries are written.',
    off: 'Turn tidying on to get summaries.',
    pick: 'Pick a plan to get summaries.',
    room: 'None of your plans can write summaries right now.',
  },
  [MESSAGES_PART]: {
    pause: 'Tidying is paused, so no messages are read.',
    off: 'Turn tidying on to find what was said.',
    pick: 'Pick a plan to find what was said.',
    room: 'None of your plans can read messages right now.',
  },
};
/** The same where there is no T3 on this computer, whatever else is set. */
const WAITS_FOR_T3 = 'This starts once T3 runs on this computer and you pick one of its plans.';
/** Messages are read only while their switch is on, also when a person asks for that part alone. */
const WAITS_FOR_SWITCH = 'Turn this on first.';
/** Messages go to the plan that the person picked, and never to one that takes its place for a while. */
const WAITS_FOR_PICKED = 'This waits until the plan you picked can run again.';
/** What earlier versions stored as the result of a run that had only waited. */
const ONLY_WAITED: readonly unknown[] = [WAITS.summarize_comms.pick, 'Tidying is off, so no summary was written.'];

const tasks = [
  { id: 'reconcile_cards', label: 'Clear old asks',
    description: 'Closes an ask once a newer one in the same thread takes its place, and a review once its pull request is merged or closed.', run: reconcileOpenCards },
  { id: 'reconcile_comms', label: 'Clear answered conversations',
    description: 'Takes a conversation off your list once you or a teammate answered it.', run: reconcileComms },
  { id: 'triage_degraded_health', label: 'Watch tools and sign-ins',
    description: 'Adds a card when a tool stops working or a sign-in runs out, and closes it once that works again.', run: triageHealth },
  { id: 'summarize_comms', label: 'Summarize who waits',
    description: 'Writes two sentences and the open points about each person who waits for your answer. The plan reads what you wrote each other, with names, channels, mail subjects and days.',
    run: summarizeComms },
  { id: MESSAGES_PART, label: 'Find what was said about your work',
    description: 'Shows in each workstream what was said about it. The plan you picked reads your messages of the last 30 days for that, with names, channels, mail subjects and days, the titles of your work and whom each task waits for.',
    run: readMessages },
];

export function isAutomationTask(id: string): boolean {
  return tasks.some((task) => task.id === id);
}

const identifier = z.string().trim().refine((id) => !id || isValidProviderOrModel(id), 'Invalid identifier');
export const automationSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  provider: identifier.optional(),
  model: identifier.optional(),
  effort: z.string().refine((value) => !value || EFFORT_PATTERN.test(value),
    'Use up to 32 letters, numbers, underscores or hyphens.').nullable().optional(),
  intervalMinutes: z.number().int().min(0).max(1440).optional(),
  tasks: z.record(z.string().refine(isAutomationTask, 'Unknown automation task'), z.boolean()).optional(),
}).strict();

interface Picks {
  /** The plan picked under each T3 profile, by the profile's ID. */
  byProfile: Map<string, Plan>;
  /** The ID of the plan that may sort the work, by profile. It counts only while it is the plan picked there. */
  sorting: Map<string, string>;
  /** The profile of the newest pick, or null when that pick was cleared. */
  newest: string | null;
}

function storedPicks(store: Store): Map<string, Plan> {
  const picks = new Map<string, Plan>();
  let raw: unknown;
  try {
    raw = JSON.parse(store.getMeta(PICKS_KEY) ?? '{}');
  } catch {
    // An unreadable record proves no pick.
  }
  for (const [profile, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    const parsed = automationSettingsPatch.safeParse(value);
    if (parsed.success && parsed.data.provider && parsed.data.model) {
      picks.set(profile, { provider: parsed.data.provider, model: parsed.data.model, effort: parsed.data.effort || null });
    }
  }
  return picks;
}

function storedSorting(store: Store): Map<string, string> {
  try {
    const raw = JSON.parse(store.getMeta(SORTING_KEY) ?? '{}') as unknown;
    return new Map(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([, plan]) => typeof plan === 'string'));
  } catch {
    return new Map();
  }
}

function initialSettings(store: Store): { state: AutomationSettingsState; picks: Picks; undecided: Set<string> } {
  let saved: Partial<AutomationSettingsState> = {};
  try {
    saved = JSON.parse(store.getMeta(SETTINGS_KEY) ?? '{}') ?? {};
  } catch {
    // An unreadable preferences row cannot authorize a provider call.
  }
  const undecided = new Set<string>();
  const defaults = tasks.map(({ id, label, description }): AutomationTaskConfig => {
    const stored = Array.isArray(saved.tasks) ? saved.tasks.find((entry) => entry?.id === id) : undefined;
    if (id === MESSAGES_PART && typeof stored?.enabled !== 'boolean') undecided.add(id);
    const previous = ONLY_WAITED.includes(stored?.lastSummary) ? undefined : stored;
    const interrupted = previous?.lastStatus === 'running';
    return {
      id, label, description, enabled: stored?.enabled ?? !undecided.has(id),
      lastRunAt: previous?.lastRunAt ?? null, lastStatus: interrupted ? 'error' : previous?.lastStatus ?? 'idle',
      lastSummary: storedWords(previous?.lastSummary, Boolean(previous?.lastError)),
      lastError: interrupted ? STOPPED_SHORT : storedWords(previous?.lastError),
      lastDurationMs: previous?.lastDurationMs ?? null,
    };
  });
  const parsed = automationSettingsPatch.safeParse({
    enabled: saved.enabled, provider: saved.provider, model: saved.model,
    effort: saved.effort, intervalMinutes: saved.intervalMinutes,
  });
  const options = parsed.success ? parsed.data : {};
  // Only a plan the person picked is kept. An earlier build saved one by itself on upgrade, and its
  // note may since have changed, so the record of the person's own pick decides. A plan saved before
  // that record existed is asked about once.
  let chosen: { provider?: unknown; model?: unknown; profile?: unknown } = {};
  try {
    chosen = JSON.parse(store.getMeta(CHOSEN_KEY) ?? '{}') ?? {};
  } catch {
    // An unreadable record proves no pick.
  }
  const autoPicked = Boolean(options.provider || options.model) &&
    (chosen.provider !== options.provider || chosen.model !== options.model);
  if (autoPicked) Object.assign(options, NO_PLAN);
  const plan: Plan = { provider: options.provider ?? '', model: options.model ?? '', effort: options.effort || null };
  const picks: Picks = { byProfile: storedPicks(store), sorting: storedSorting(store), newest: null };
  if (typeof chosen.profile === 'string') {
    // An earlier build knows the newest pick only, and may have changed or cleared it since. It also
    // moves a pick made before T3 named its profile, so the copy here must not come back over that one.
    if (chosen.profile !== 'local') picks.byProfile.delete('local');
    if (plan.provider && plan.model) {
      picks.byProfile.set(chosen.profile, plan);
      picks.newest = chosen.profile;
    } else {
      picks.byProfile.delete(chosen.profile);
    }
  }
  // An earlier build changes a pick and knows nothing of its mark, which ends with the pick all the same.
  for (const [profile, plan] of picks.sorting) {
    if (picks.byProfile.get(profile)?.provider !== plan) picks.sorting.delete(profile);
  }
  const state: AutomationSettingsState = {
    enabled: options.enabled ?? true, ...plan, intervalMinutes: options.intervalMinutes ?? 15, tasks: defaults,
    recentRuns: (Array.isArray(saved.recentRuns) ? saved.recentRuns : [])
      .filter((run) => run && typeof run === 'object' && !ONLY_WAITED.includes(run.summary)).slice(0, 20)
      .map((run) => ({
        ...run, taskLabel: storedWords(run.taskLabel) ?? run.taskId,
        summary: storedWords(run.summary, Boolean(run.error)), error: storedWords(run.error),
      })),
    updatedAt: saved.updatedAt ?? null,
    providerNote: autoPicked ? WAITING_NOTE : storedWords(saved.providerNote)?.slice(0, 400) ?? null,
    suggestedPlan: suggestedFrom(saved.suggestedPlan),
    // Both are filled in each time the settings are read.
    profile: '', sorting: false,
  };
  return { state, picks, undecided };
}

function suggestedFrom(value: unknown): AutomationSuggestedPlan | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 200;
  // An offer saved without its profile, by an earlier build, is dropped: the next pass offers again.
  if (!text(v.provider) || !text(v.model) || !text(v.displayName) || !text(v.profile)) return null;
  if (!isValidProviderOrModel(v.provider as string) || !isValidProviderOrModel(v.model as string)) return null;
  const effort = typeof v.effort === 'string' && EFFORT_PATTERN.test(v.effort) ? v.effort : null;
  return { provider: v.provider as string, model: v.model as string, effort, displayName: v.displayName as string, profile: v.profile as string };
}

export class AutomationService {
  private readonly active = new Map<string, AbortController>();
  /** For the questions that go on outside of a run. */
  private atOnce = new AbortController();
  private stopping = false;
  /** A run of everything goes on. It is at one part at a time, so `active` alone does not tell. */
  private whole = false;
  /** The names T3 gave its plans, by their IDs. */
  private readonly planNames = new Map<string, string>();
  /** The models of each plan, by its ID. */
  private readonly planModels = new Map<string, MaintenanceModelCandidate['models']>();
  /** Its plan is the newest pick, whichever profile that was made under. Read `settings` for the plan that counts now. */
  private readonly state: AutomationSettingsState;
  private readonly picks: Picks;
  /**
   * The parts that send more than the pick of a plan agrees to, while the person neither turned them on nor off. They
   * are off. An agreement in setup that names what they send turns them on, and leaves alone whatever the person decided.
   */
  private readonly undecided: Set<string>;
  /** Goes up with each change of the settings, so whoever keeps what it made of them knows when to look again. */
  changes = 0;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    /** Says that a run may have changed what the open pages show. */
    private readonly announce: () => void,
    /** Picks the subscription each run uses. Without it, runs use the saved one as it is. */
    private readonly planner?: MaintenancePlanner,
    /** The people in Comms and their summaries. Without it, none are written. */
    private readonly comms?: AboutDeps,
    /** Finds what was said about the person's workstreams. Without it, none are read. */
    private readonly workMessages?: { readByPlan: (plan: MessagesPlan) => Promise<ReadOutcome> }
  ) {
    ({ state: this.state, picks: this.picks, undecided: this.undecided } = initialSettings(store));
    // Reworded in place: a card the person closed stays closed when the next pass writes it again.
    for (const id of [PICK_CARD_ID, PLAN_CARD_ID]) store.rewordCard(id, (text) => inTodaysWords(text));
    // The time of the last change moves only when this start changed something, such as a run that the last stop cut off.
    const saved = store.getMeta(SETTINGS_KEY);
    if (saved === null) store.setMeta(SETTINGS_KEY, this.stored());
    else if (saved !== this.stored()) this.save();
    // A mark that ended while an earlier build ran goes from the disk too, or it would count again as
    // soon as that build picks the first plan once more.
    this.saveSorting();
  }

  /** When something of it last changed. Open pages compare it with what they have. */
  get updatedAt(): string | null {
    return this.state.updatedAt;
  }

  private stored(): string {
    // Read anew each time the settings are read, so neither is stored here.
    const { profile: _profile, sorting: _sorting, ...stored } = this.state;
    // A switch that nobody touched is left out, so a later start knows that too.
    const parts = stored.tasks.map((task) => (this.undecided.has(task.id) ? { ...task, enabled: undefined } : task));
    return JSON.stringify({ ...stored, tasks: parts });
  }

  private save() {
    // Later than before in any case, so a page also sees two changes at once, and one after the clock was set back.
    this.state.updatedAt = new Date(Math.max(Date.now(), Date.parse(this.state.updatedAt ?? '') + 1 || 0)).toISOString();
    this.store.setMeta(SETTINGS_KEY, this.stored());
  }

  private saveSorting() {
    this.store.setMeta(SORTING_KEY, JSON.stringify(Object.fromEntries(this.picks.sorting)));
  }

  private savePicks() {
    const { byProfile, newest } = this.picks;
    const plan = newest === null ? undefined : byProfile.get(newest);
    Object.assign(this.state, plan ?? NO_PLAN);
    // Together, because a record that does not match the settings loads as no pick.
    this.store.transaction(() => {
      this.store.setMeta(PICKS_KEY, JSON.stringify(Object.fromEntries(byProfile)));
      this.saveSorting();
      if (plan) this.store.setMeta(CHOSEN_KEY, JSON.stringify({ provider: plan.provider, model: plan.model, profile: newest }));
      else this.store.deleteMeta(CHOSEN_KEY);
      this.save();
    });
  }

  get settings(): AutomationSettingsState {
    const settings = structuredClone(this.state);
    settings.profile = profileOnDisk(this.config);
    // An offer made under another T3 profile is not shown: its plan may not exist on this one.
    if (settings.suggestedPlan && settings.suggestedPlan.profile !== settings.profile) settings.suggestedPlan = null;
    // A pick made under another T3 profile does not count here, so Settings shows this one's or none.
    const pick = this.currentPick();
    Object.assign(settings, pick ?? NO_PLAN);
    settings.sorting = pick !== null && this.picks.sorting.get(settings.profile) === pick.provider;
    // The note that tidying waits for a pick was written under a profile that had none.
    if (pick && settings.providerNote === WAITING_NOTE) settings.providerNote = null;
    // Settings shows the pause as soon as the T3 folder changes profile, not only after a pass.
    const refused = t3ProfileProblem(this.config);
    if (refused) Object.assign(settings, { providerNote: PAUSED + refused, suggestedPlan: null });
    for (const task of settings.tasks) {
      const waits = waitsFor(task, settings, this.config);
      if (waits) task.waitsFor = waits;
    }
    return settings;
  }

  /** Whether tidying runs now, all of it or one part. */
  get busy(): boolean {
    return this.whole || this.active.size > 0;
  }

  close() {
    this.stopping = true;
    for (const controller of this.active.values()) controller.abort();
    this.stopAtOnce();
  }

  /** Ends the questions that go on outside of a run. */
  private stopAtOnce() {
    this.atOnce.abort();
    this.atOnce = new AbortController();
  }

  /** Whether a plan may be asked outside of a run, as far as that is known without a word from T3. */
  get mayAskAtOnce(): boolean {
    return this.state.enabled && !this.stopping && t3ProfileProblem(this.config) === null && this.currentPick() !== null;
  }

  /**
   * The plan for one question that does not wait for the next run: the one a run would take now. `quick` has its model think
   * as little as it can. `allow` says why nothing may go out any more, or null, and is asked right before the send. While none
   * can serve, the card that asks for one is up by the time this answers.
   */
  async planAtOnce(about: Row, signal?: AbortSignal, quick = false): Promise<NotAsked | { plan: Plan; name: string; signal: AbortSignal; allow: SendCheck }> {
    if (this.stopping) return { none: 'stopped', why: STOPPED_SHORT };
    if (!this.state.enabled) return { none: 'no-plan', why: 'Tidying is off.' };
    const { signal: changed } = this.atOnce;
    const chosen = await this.choosePlan().catch(() => null);
    // Read after the wait, as a run reads it: a pick made while T3 answered counts.
    const pick = this.currentPick();
    if (!pick) return { none: 'no-plan', why: NO_PICK };
    const taken = chosen ?? pick;
    if (!taken.provider || !taken.model) return { none: 'no-room', why: `${NONE_CAN}.` };
    const model = this.planModels.get(taken.provider)?.find(({ id }) => id === taken.model);
    const plan = quick && model?.efforts.some(({ value }) => value === 'low') ? { ...taken, effort: 'low' } : taken;
    const basis = { ...pick, profile: profileOnDisk(this.config) };
    const stop = signal ? AbortSignal.any([signal, changed]) : changed;
    return {
      plan, name: this.planNames.get(plan.provider) ?? plan.provider, signal: stop,
      allow: () => (this.state.enabled ? this.permit(basis, stop) : INTERRUPTED) ?? (this.mayRead()(about) ? null : STOPPED_GONE),
    };
  }

  /** Which rows a plan may read now, see `TaskContext`. */
  mayRead(): (row: Row) => boolean {
    const hidden = this.comms?.hiddenGroups() ?? new Set<string>();
    return (row) => this.config.workspaces.some(({ id }) => id === row.workspace) && !isHidden(row, hidden);
  }

  /** The plan tidying runs on, or null while no pick of the person's holds for the T3 profile on disk. */
  planInUse(): MaintenanceModelConfig | null {
    const { provider, model, effort } = this.settings;
    return provider && model ? { providerInstanceId: provider, model, effort } : null;
  }

  /**
   * Applies a settings change. A change to the plan, its provider, model or effort, names
   * `opts.profile`, the T3 profile the plan was listed under, and is applied only while that is the
   * profile on disk. Nothing falls back to the disk, so a plan listed under one profile is never saved
   * under another, and a refused change leaves the saved pick as it was. The picks of other profiles
   * are never touched. `opts.sorting` says that the page also named what sorting the work sends, and
   * `opts.messages` that setup named what finding the messages about it sends.
   */
  update(patch: z.infer<typeof automationSettingsPatch>, opts: { profile?: string; sorting?: boolean; messages?: boolean } = {}) {
    const { tasks: enabled, provider, model, effort, ...options } = patch;
    let plan: Plan | null = null;
    let changedProvider = false;
    if (touchesPlan(patch)) {
      if (opts.profile === undefined) throw new Error('A plan is saved only with the T3 profile it was listed under.');
      if (opts.profile !== profileOnDisk(this.config)) throw new PickProfileChangedError();
      const before = this.currentPick() ?? NO_PLAN;
      plan = {
        provider: provider ?? before.provider, model: model ?? before.model,
        effort: (effort === undefined ? before.effort : effort) || null,
      };
      changedProvider = plan.provider !== before.provider || plan.model !== before.model;
    }
    for (const [id, controller] of this.active) {
      if (changedProvider || enabled?.[id] === false || options.enabled === false) controller.abort();
    }
    if (changedProvider || options.enabled === false) this.stopAtOnce();
    Object.assign(this.state, options);
    // The operator picked a plan: the note about Dusk's own pick no longer applies, and nothing
    // waits for a pick.
    if (changedProvider) this.state.providerNote = null;
    if (plan?.provider && plan.model) {
      this.picks.byProfile.set(opts.profile!, plan);
      this.picks.newest = opts.profile!;
      // A plan that takes another one's place on a page without those words may not sort.
      if (opts.sorting) this.picks.sorting.set(opts.profile!, plan.provider);
      else if (this.picks.sorting.get(opts.profile!) !== plan.provider) this.picks.sorting.delete(opts.profile!);
      if (provider !== undefined || model !== undefined) {
        this.state.suggestedPlan = null;
        this.closeCard(PICK_CARD_ID);
        // It asked for this. The next run raises it again when none of the plans can tidy then either.
        this.closeCard(PLAN_CARD_ID);
      }
    } else if (plan) {
      // Cleared, or only half a plan, which is none.
      this.picks.byProfile.delete(opts.profile!);
      this.picks.sorting.delete(opts.profile!);
      if (this.picks.newest === opts.profile) this.picks.newest = null;
    }
    for (const task of this.state.tasks) {
      if (enabled && Object.hasOwn(enabled, task.id)) task.enabled = enabled[task.id];
      else if (opts.messages && plan?.provider && this.undecided.has(task.id)) task.enabled = true;
      else continue;
      this.undecided.delete(task.id);
    }
    this.changes += 1;
    if (plan) this.savePicks();
    else this.save();
    const { settings } = this;
    // What a plan wrote about people stays only while the person lets one write it.
    if (!configured(settings) || !settings.tasks.some(({ id, enabled: on }) => id === 'summarize_comms' && on)) this.comms?.summaries.keepOnly([]);
    return settings;
  }

  /** The person's current pick: the plan they picked under the T3 profile on disk now. */
  private currentPick(): Plan | null {
    const { byProfile, sorting, newest } = this.picks;
    const disk = profileOnDisk(this.config);
    // A pick made before T3 first named its profile, such as at the end of a first setup while T3
    // was still starting, belongs to the first profile the folder names, unless this inbox is
    // bound to another one. It is recorded under that profile once.
    const unnamed = byProfile.get('local');
    const bound = this.config.t3BoundEnvironmentId;
    if (unnamed && disk !== 'local' && (!bound || bound === disk)) {
      byProfile.delete('local');
      byProfile.set(disk, unnamed);
      // The mark moves along, and so does its absence: the pick that was here before is gone.
      const sorter = sorting.get('local');
      sorting.delete('local');
      if (sorter) sorting.set(disk, sorter);
      else sorting.delete(disk);
      if (newest === 'local') this.picks.newest = disk;
      this.savePicks();
    }
    return byProfile.get(disk) ?? null;
  }

  /**
   * Whether a model call may go out now for a run that took `plan`, based on the pick `basis` it
   * started from: nothing interrupted it, the T3 folder is still this inbox's profile and the one the
   * run started under, and the person's current pick is still that basis. Two profiles may hold the
   * same pick, so the plan alone does not show a switch. The plan itself is that pick or a move from it.
   */
  private permit(basis: Basis | null, signal: AbortSignal): string | null {
    if (signal.aborted || this.stopping) return INTERRUPTED;
    const refused = t3ProfileProblem(this.config);
    if (refused) return PAUSED + refused;
    const pick = this.currentPick();
    if (!pick) return NO_PICK;
    if (!basis || pick.provider !== basis.provider || pick.model !== basis.model) return STOPPED_CHANGED;
    // A pick made before T3 named its profile follows the first one it names, see `currentPick`.
    if (basis.profile !== 'local' && basis.profile !== profileOnDisk(this.config)) return STOPPED_CHANGED;
    return null;
  }

  private note(text: string | null) {
    if (this.state.providerNote === text) return;
    this.state.providerNote = text;
    this.save();
  }

  private suggest(plan: AutomationSuggestedPlan | null) {
    if (JSON.stringify(this.state.suggestedPlan) === JSON.stringify(plan)) return;
    this.state.suggestedPlan = plan;
    this.save();
  }

  /**
   * The subscription this run uses, or an empty plan when only the fixed rules may run. Nothing goes
   * to a model until the person has picked a plan: with none saved, one Needs You card names the plan
   * with the most room, which Settings lists first. When the saved plan cannot serve, the next plan
   * with room serves this run only. When none can, one Needs You card says why and closes once a plan
   * can serve. A plan T3 has by itself stays in use while T3 is not there to name it. While the T3
   * folder is another profile than this inbox's, tidying is paused.
   */
  async choosePlan(): Promise<Pick<AutomationSettingsState, 'provider' | 'model' | 'effort'>> {
    const rulesOnly = { ...NO_PLAN };
    const refused = t3ProfileProblem(this.config);
    if (refused) {
      // Nothing is offered while paused: the plan offered before came from the bound profile's T3.
      this.suggest(null);
      this.closeCard(PICK_CARD_ID);
      this.note(PAUSED + refused);
      return rulesOnly;
    }
    if (this.state.providerNote?.startsWith(PAUSED)) this.note(null);
    if (!this.planner) return this.currentPick() ?? rulesOnly;
    const asked = profileOnDisk(this.config);
    const { candidates, leftOut, live } = await this.planner.candidates({ inUse: () => this.planInUse() });
    // Read the saved plan after the wait: the operator may have picked one while T3 answered.
    const saved = this.currentPick() ?? rulesOnly;
    for (const { providerInstanceId: id, displayName, models } of candidates) {
      this.planNames.set(id, displayName);
      this.planModels.set(id, models);
    }
    // Plans read under a profile the folder no longer names are not offered or acted on here.
    if (profileOnDisk(this.config) !== asked) {
      // An offer and its Needs You card from a profile the folder no longer names are withdrawn.
      if (this.state.suggestedPlan && this.state.suggestedPlan.profile !== profileOnDisk(this.config)) {
        this.suggest(null);
        this.closeCard(PICK_CARD_ID);
      }
      return saved;
    }
    const ranked = rankPlans(candidates);
    const best = ranked.find((c) => c.quota.healthy);
    if (!saved.provider || !saved.model) {
      if (best) {
        const pick = candidateChoice(best);
        this.suggest({ provider: pick.providerInstanceId, model: pick.model, effort: pick.effort, displayName: best.displayName, profile: asked });
        this.closeCard(PLAN_CARD_ID);
        this.raisePickCard(best, live);
        this.note(WAITING_NOTE);
      } else if (candidates.length) {
        this.suggest(null);
        this.closeCard(PICK_CARD_ID);
        this.raisePlanCard(ranked, '');
        this.note(NONE_NOTE);
      } else {
        // No plan in sight: an offer made earlier may be out of date, so none is shown.
        this.suggest(null);
        this.closeCard(PICK_CARD_ID);
      }
      return rulesOnly;
    }
    this.suggest(null);
    this.closeCard(PICK_CARD_ID);
    if (this.state.providerNote === WAITING_NOTE) this.note(null);
    // With no plan in sight, T3 is not answering or not set up here: that proves nothing against a
    // saved plan, and is no reason for a card. Setup says plainly when no subscription can tidy. The
    // same goes for a list T3 did not send itself, when it lacks the saved plan and its program could
    // start, and when it names the plan without the saved model. A saved plan listed with a reason cannot run.
    const savedProvider = candidates.find((c) => c.providerInstanceId === saved.provider);
    const row = leftOut.find((p) => p.providerInstanceId === saved.provider);
    const unlisted = !live && !savedProvider && !row;
    const problem = unlisted ? this.planner.problem(saved.provider) : null;
    if (unlisted && !problem) return this.back(saved);
    if (!row && candidates.length === 0) return saved;
    const left = row ?? (problem && this.planner.mayHave(saved.provider) ? { displayName: 'The saved plan', ...problem } : null);
    const current = !live || savedProvider?.models.some((m) => m.id === saved.model) ? savedProvider : undefined;
    if (!best) {
      this.raisePlanCard(ranked, saved.provider, left);
      this.note(NONE_NOTE);
      return rulesOnly;
    }
    this.closeCard(PLAN_CARD_ID);
    if (current?.quota.healthy) return this.back(saved);
    const why = current ? planProblem(current, saved.provider)
      : savedProvider ? 'no longer offers the saved model' : left ? 'cannot tidy' : 'is no longer in T3';
    this.note(joined(
      `${(savedProvider ?? left)?.displayName ?? 'The saved plan'} ${why}, so tidying used ${best.displayName} this time. It goes back once the saved plan can serve.`,
      row ? null : left?.reason ?? null,
    ));
    const pick = candidateChoice(best);
    return { provider: pick.providerInstanceId, model: pick.model, effort: pick.effort };
  }

  /** Tidying runs on the saved plan again, so the card and a note about another plan are out of date. */
  private back<T>(saved: T): T {
    this.closeCard(PLAN_CARD_ID);
    if (standsIn(this.state.providerNote) || this.state.providerNote?.startsWith(NONE_CAN)) this.note(null);
    return saved;
  }

  private raisePickCard(best: MaintenanceModelCandidate, live: boolean) {
    const title = 'Pick a plan for tidying';
    const summary = WAITING_NOTE;
    // How much is left is said only as T3 says it now: this card stays open for days.
    const room = !live || best.quota.headroomPct === null ? 'is signed in and ready' : `has the most room (${best.quota.headroomPct}% left)`;
    this.upsertHealthCard(PICK_CARD_ID, 'health:pick-tidying-plan', 'pick-tidying-plan', title, summary,
      summary + `\n\n${TIDYING_DISCLOSURE} ` +
      `${best.displayName} ${room}, so Settings offers it first.`,
      PICK_PLAN);
  }

  /** `left` is the saved plan when it is one that tidying cannot use. */
  private raisePlanCard(ranked: readonly MaintenanceModelCandidate[], saved: string, left?: (PlanProblem & { displayName: string }) | null) {
    const others = ranked.map((c) => `${c.displayName} ${planProblem(c, saved)}`).join('; ');
    const summary = joined(`${NONE_CAN}${others && `: ${others}`}.`, left ? `${left.displayName}: ${left.reason}` : null);
    // Only the picked model is full, so a pick in Settings helps at once and nobody has to wait.
    const other = ranked.find((c) => c.providerInstanceId === saved && c.models.some((m) => m.quota?.healthy));
    this.upsertHealthCard(PLAN_CARD_ID, 'health:maintenance-plan', 'maintenance-plan', 'Give tidying a plan', summary,
      summary + `\n\n${other ? `Another model of ${other.displayName} has room.`
        : joined(left?.advice ?? null, others ? PUT_RIGHT : null, `Settings shows the plan ${BRAND.name} uses.`)}`,
      { text: other ? 'Pick another model' : 'See your plans', to: 'tidying-plan' });
  }

  private upsertHealthCard(
    id: string, sourceRef: string, checkId: string, title: string, summary: string, body: string, fix: AlertFix
  ) {
    const alert: AlertInfo = { fix, since: null };
    this.store.upsertCard({
      id, fingerprint: id, source: 'health', sourceRef,
      workspace: fallbackWorkspaceId(this.config),
      kind: 'connector_alert', priority: 'high', basePriority: 'high', score: 90,
      title, summary, body,
      status: 'open', askCreatedAt: new Date().toISOString(), threadId: null, threadLink: null, threadTitle: null,
      sender: BRAND.name, channel: 'Health', buriedTurns: 0, recommendedDefault: null, defaultDeadlinePkt: null,
      reversibleDefault: false, items: [{ ask: title, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
      appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null, metadata: { checkId, alert },
    });
  }

  private closeCard(id: string) {
    const card = this.store.getCardById(id);
    const resolutionNote = 'recovered_automatically';
    // Once a plan can tidy again, the next time none can is news, also for a person who was done with this one.
    const over = card?.status === 'done' && (id !== PLAN_CARD_ID || card.resolutionNote === resolutionNote);
    if (card && !over) this.store.updateCardStatus(id, 'done', { resolutionNote });
  }

  /** One run of everything at a time, whoever starts it. One part by itself is left out only while that part runs. */
  async run(taskId?: string, scheduled = false): Promise<Awaited<ReturnType<typeof this.runParts>>> {
    const outcome: TidyingOutcome = { closed: [], did: '', unfinished: '', hold: null };
    if (!taskId && this.busy) {
      const runs: AutomationRunRecord[] = [];
      return { ...outcome, already: true, ok: true, summary: 'Tidying is running already.', settings: this.settings, runs, run: runs[0] };
    }
    if (!taskId) this.whole = true;
    // Most runs have ended before anybody could read that they began.
    const shown = setTimeout(this.announce, SHOWN_AFTER_MS);
    try {
      return await this.runParts(outcome, taskId, scheduled);
    } finally {
      clearTimeout(shown);
      if (!taskId) this.whole = false;
      this.announce();
    }
  }

  private async runParts(outcome: TidyingOutcome, taskId: string | undefined, scheduled: boolean) {
    const runs: AutomationRunRecord[] = [];
    let waiting = '';
    let plan: Plan | undefined;
    // The pick this run starts from. A model call goes out only while it is still the person's pick.
    let basis: Basis | null = null;
    for (const task of this.state.tasks) {
      if (this.stopping || (scheduled && (!this.state.enabled || !this.state.intervalMinutes))) break;
      if (taskId ? task.id !== taskId : !task.enabled) continue;
      const trigger = scheduled ? 'scheduled' : taskId ? 'manual' : 'run_all';
      if (!plan) {
        const chosen = await this.choosePlan().catch(() => null);
        // Read after the wait, as choosePlan reads it: a pick made while T3 answered is this run's basis.
        const pick = this.currentPick();
        basis = pick && { ...pick, profile: profileOnDisk(this.config) };
        plan = chosen ?? pick ?? NO_PLAN;
      }
      const waits = waitsFor(task, { ...this.settings, ...plan }, this.config);
      // One that can do nothing is not run, so nothing says that it did. A press on it alone is told why.
      if (!waits) runs.push(await this.runOne(task, trigger, outcome, plan, basis));
      else if (taskId) runs.push(notRun(task, trigger, waits));
      else waiting = waits;
    }
    this.store.reconcileWorkstreamsFromOpenCards();
    return {
      ...outcome,
      // Without a T3 there is no plan to pick, and nothing keeps tidying from what it can do.
      hold: !this.state.tasks.some((task) => task.enabled) ? 'parts' as const : withoutT3(this.config) ? null : holdOf({ ...this.settings, ...plan }),
      // One that runs already is none that failed.
      ok: runs.every((run) => run.status !== 'error'),
      // Why one failed goes along. Without its plan each fails for the same reason, which is said once.
      summary: joined(...new Set(runs.flatMap((run) => [run.summary, run.error]))) || waiting || 'Everything that tidying does is turned off.',
      settings: this.settings, runs, run: runs[0],
    };
  }

  private async runOne(
    task: AutomationTaskConfig,
    trigger: AutomationRunRecord['trigger'],
    outcome: TidyingOutcome,
    plan?: Plan,
    basis: Basis | null = null
  ) {
    const start = Date.now();
    const settings = { ...this.settings, ...plan };
    const record: AutomationRunRecord = {
      ...notRun(task, trigger, null), startedAt: new Date(start).toISOString(), finishedAt: null, status: 'running', durationMs: null,
      provider: settings.provider || null, model: settings.model || null, effort: settings.effort,
    };
    if (this.active.has(task.id)) {
      record.status = 'skipped';
      record.summary = `“${task.label}” is running already.`;
      outcome.unfinished = joined(outcome.unfinished, record.summary);
    } else {
      const controller = new AbortController();
      this.active.set(task.id, controller);
      task.lastRunAt = record.startedAt;
      task.lastStatus = 'running';
      task.lastSummary = task.lastError = task.lastDurationMs = null;
      try {
        this.save();
        this.announce();
        const definition = tasks.find((entry) => entry.id === task.id)!;
        const result: TaskResult = await definition.run({
          closed: outcome.closed,
          store: this.store, config: this.config, settings, signal: controller.signal,
          planName: this.planNames.get(settings.provider) ?? settings.provider,
          permit: () => this.permit(basis, controller.signal), byHand: trigger !== 'scheduled', comms: this.comms,
          workMessages: this.workMessages,
          isPicked: basis?.provider === settings.provider && basis.model === settings.model,
          mayRead: () => this.mayRead(),
        });
        record.status = result.error ? 'error' : 'ok';
        record.summary = result.summary || null;
        record.error = result.error ?? null;
        outcome.did = joined(outcome.did, result.did ?? '');
        // Without its plan each part ends for the same reason, which is said once.
        const why = result.error ?? result.stopped ?? '';
        if (!outcome.unfinished.includes(why)) outcome.unfinished = joined(outcome.unfinished, why);
      } catch {
        record.status = 'error';
        record.error = THREW;
        record.summary = `“${task.label}” did not finish.`;
        outcome.unfinished = joined(outcome.unfinished, record.summary, THREW);
      } finally {
        this.active.delete(task.id);
      }
    }
    const end = Date.now();
    record.finishedAt = new Date(end).toISOString();
    record.durationMs = Math.max(0, end - start);
    if (record.status !== 'skipped') {
      task.lastStatus = record.status;
      task.lastSummary = record.summary;
      task.lastError = record.error;
      task.lastDurationMs = record.durationMs;
    }
    this.state.recentRuns = [record, ...this.state.recentRuns].slice(0, 20);
    this.save();
    return record;
  }
}

/** A run that did nothing, with the reason. */
function notRun(task: AutomationTaskConfig, trigger: AutomationRunRecord['trigger'], summary: string | null): AutomationRunRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), taskId: task.id, taskLabel: task.label, trigger, startedAt: now, finishedAt: now, status: 'skipped', summary,
    error: null, durationMs: 0, provider: null, model: null, effort: null,
  };
}

/** Why no plan takes part in tidying now, or null when one does. */
function holdOf({ enabled, provider, model, providerNote }: AutomationSettingsState): Hold | null {
  if (providerNote?.startsWith(PAUSED)) return 'pause';
  if (!enabled) return 'off';
  if (providerNote?.startsWith(NONE_CAN)) return 'room';
  return provider && model ? null : 'pick';
}

/** What has to happen before this part can do anything, or null when it can run now. */
function waitsFor({ id, enabled }: AutomationTaskConfig, settings: AutomationSettingsState, config: RuntimeConfig): string | null {
  const hold = WAITS[id] ? holdOf(settings) : null;
  if (hold) return withoutT3(config) ? WAITS_FOR_T3 : WAITS[id][hold];
  if (id !== MESSAGES_PART) return null;
  if (!enabled) return WAITS_FOR_SWITCH;
  return standsIn(settings.providerNote) ? WAITS_FOR_PICKED : null;
}

/** Whether a note says that another plan took the place of the picked one. */
const standsIn = (note: string | null) => note?.includes(' this time.') ?? false;

/** Why a plan cannot serve, to finish a sentence that starts with its name. `saved` is the plan the person picked. */
export function planProblem(c: MaintenanceModelCandidate, saved: string): string {
  if (c.quota.note === 'Signed out in T3') return 'is signed out in T3';
  if (c.quota.note === 'Turned off in T3') return 'is turned off in T3';
  if (c.quota.note === 'T3 cannot find its program') return 'has no program that T3 can find';
  if (c.quota.note === 'T3 reports an error') return 'has an error in T3';
  if (c.quota.exhausted) return `is out of room${c.quota.oneModel && c.providerInstanceId === saved ? ' for the model you picked' : ''}`;
  return 'cannot serve right now';
}

function configured(settings: AutomationSettingsState) {
  return Boolean(settings.enabled && settings.provider && settings.model);
}

function excerpt(value: string) {
  return withoutLinksAndKeys(value).slice(0, 600);
}

function currentCard(store: Store, original: InboxCard) {
  const card = store.getCardById(original.id);
  return card && eligibleCard(card) && card.kind === original.kind && card.workspace === original.workspace &&
    card.threadId === original.threadId && card.askMessageId === original.askMessageId &&
    card.askCreatedAt === original.askCreatedAt && card.summary === original.summary &&
    !card.metadata.answeredDecisions && JSON.stringify(card.items) === JSON.stringify(original.items);
}

/**
 * The run's result after a model call: a refused call ends the task quietly with its reason. `did` is
 * what was done until then, or empty: a run that stopped early cannot say that there was nothing to do.
 */
function afterCall<T>(result: LlmResult<T>, signal: AbortSignal, did: string): TaskResult | null {
  if (result.ok && !signal.aborted) return null;
  // Stopped by the send check before anything started: quiet, with the reason.
  if (!result.ok && result.refused && !signal.aborted) return ended(did, '', result.error);
  return { summary: did, did, error: result.ok ? INTERRUPTED : result.error };
}

async function reconcileOpenCards({ store, config, settings, signal, permit, mayRead, closed }: TaskContext): Promise<TaskResult> {
  closed.push(...reconcileCards(store));
  // What it did is not said once more in words: the closed cards themselves tell.
  const end = ({ did, ...result }: TaskResult): TaskResult => result;
  const soFar = () => (closed.length ? asksCleared(closed.length) : '');
  if (!configured(settings)) return end(ended(soFar(), asksCleared(0)));

  const groups = groupedCards(store.listCards('open').filter((card) =>
    card.kind !== 'auth_grant' && !card.metadata.answeredDecisions)).filter((group) => group.length > 1);
  for (const group of groups) {
    if (!group.every(mayRead())) continue;
    const byId = new Map(group.map((card) => [card.id, card]));
    const id = z.string().refine((value) => byId.has(value));
    const validator = z.object({
      duplicates: z.array(z.object({ olderId: id, newerId: id }).strict()).max(group.length),
    }).strict();
    const allow = () => {
      const may = mayRead();
      return permit() ?? (group.every((card) => currentCard(store, card) && may(store.getCardById(card.id)!)) ? null : STOPPED_GONE);
    };
    const before = allow();
    if (before) return end(ended(soFar(), '', before));
    const result = await runStructuredLlm(config, settings,
      prompt('Find older asks fully superseded by a newer ask in this thread. Keep distinct actions, accounts and reviews.',
        group.map((card) => ({ id: card.id, at: card.askCreatedAt, kind: card.kind,
          asks: card.items.length ? card.items.map((item) => excerpt(item.ask)) : [excerpt(card.summary)] }))),
      objectSchema({ duplicates: arrayOf(objectSchema({ olderId: stringSchema, newerId: stringSchema })) }), validator, signal, allow);
    if (!result.ok && result.tooLong) continue;
    const stop = afterCall(result, signal, soFar());
    if (stop || !result.ok) return end(stop!);
    for (const pair of result.data.duplicates) {
      const older = byId.get(pair.olderId)!;
      const newer = byId.get(pair.newerId)!;
      if (older === newer || older.reopenedAt || !(Date.parse(older.askCreatedAt) < Date.parse(newer.askCreatedAt)) ||
          !canSafelySupersede(older, newer) || !currentCard(store, older) || !currentCard(store, newer)) continue;
      closed.push(putAway(store, older, 'superseded_duplicate'));
    }
  }
  return end(ended(soFar(), asksCleared(0)));
}

const DIRECT_UNANSWERED_ASK_RE =
  /[?？]|\b(?:please|confirm|can you|could you|would you|need|send|share|let me know|approve|review|waiting on)\b/i;

/**
 * Only permit LLM-based comms closure when there is genuine multi-speaker / subsequent-reply
 * context or non-interrogative phrasing; never allow a bad model judgment to dismiss a solitary
 * unanswered direct question from a single sender.
 */
export function canLlmResolveComms(item: CommsItem): boolean {
  const msgs = item.messages ?? [];
  if (msgs.length <= 1) {
    const text = (msgs[0]?.text ?? item.fullText ?? item.preview ?? '').trim();
    return !DIRECT_UNANSWERED_ASK_RE.test(text);
  }
  const hasExternalMessages = msgs.some((m) => m.external === true);
  // 1. On conversations with external contact messages (e.g. Missive), private internal comments
  // (`external === false`) are never visible to the contact and cannot answer an external ask.
  const isEffectiveExternalOperatorReply = (m: CommsMessage) =>
    m.isOperator && (!hasExternalMessages || m.external !== false);
  let extRunStart = msgs.length;
  while (extRunStart > 0 && !isEffectiveExternalOperatorReply(msgs[extRunStart - 1])) extRunStart--;
  const extInboundRun = msgs.slice(extRunStart);
  const visibleRun = hasExternalMessages
    ? extInboundRun.filter((m) => m.external !== false)
    : extInboundRun;
  if (visibleRun.length > 0) {
    const distinctVisibleSenders = new Set(
      visibleRun.map((m) => m.sender.trim().toLowerCase()).filter(Boolean)
    );
    if (
      distinctVisibleSenders.size <= 1 &&
      visibleRun.some((m) => DIRECT_UNANSWERED_ASK_RE.test((m.text ?? '').trim()))
    ) {
      return false;
    }
  }
  // 2. Also protect solitary unanswered direct asks (including an internal teammate asking the
  // operator a fresh question after an earlier external reply) after the last operator turn.
  let anyOpRunStart = msgs.length;
  while (anyOpRunStart > 0 && !msgs[anyOpRunStart - 1].isOperator) anyOpRunStart--;
  const tailRun = msgs.slice(anyOpRunStart);
  if (tailRun.length > 0) {
    const distinctTailSenders = new Set(
      tailRun.map((m) => m.sender.trim().toLowerCase()).filter(Boolean)
    );
    if (
      distinctTailSenders.size <= 1 &&
      tailRun.some((m) => DIRECT_UNANSWERED_ASK_RE.test((m.text ?? '').trim()))
    ) {
      return false;
    }
  }
  return true;
}

const RECONCILE_COMMS_MAX_MESSAGES = 24;
const RECONCILE_COMMS_MAX_MESSAGE_CHARS = 4000;

interface ReconcileCommsEvidence {
  complete: boolean;
  messages:
    | Array<{
        sender: string;
        operator: boolean;
        visibility?: 'external' | 'internal_comment';
        external?: boolean;
        text: string;
      }>
    | string;
}

interface Pending {
  item: CommsItem;
  evidence: ReconcileCommsEvidence;
}

/**
 * The conversations of one workspace in as many questions as they need: 12 in one, or fewer when they are long, since
 * a plan may cut a long question. One that is too long by itself goes alone, so it holds up no other.
 */
export function inQuestions(entries: readonly Pending[]): Pending[][] {
  const questions: Pending[][] = [];
  let room = 0;
  for (const entry of entries) {
    const size = questionSize(JSON.stringify(entry.evidence.messages));
    if (size > room || questions.at(-1)?.length === 12) {
      questions.push([]);
      room = 150_000;
    }
    questions.at(-1)!.push(entry);
    room -= size;
  }
  return questions;
}

export function buildReconcileCommsEvidence(item: CommsItem): ReconcileCommsEvidence {
  const msgs = item.messages ?? [];
  if (msgs.length === 0) {
    const sanitized = withoutLinksAndKeys(item.fullText ?? '');
    return {
      complete: sanitized.length <= RECONCILE_COMMS_MAX_MESSAGE_CHARS,
      messages: sanitized.slice(0, RECONCILE_COMMS_MAX_MESSAGE_CHARS),
    };
  }
  let selected: CommsMessage[];
  let omittedInbound = false;
  if (msgs.length <= RECONCILE_COMMS_MAX_MESSAGES) {
    selected = msgs;
  } else {
    const tailStart = msgs.length - 12;
    const earlierInbound: CommsMessage[] = [];
    for (let idx = 0; idx < tailStart; idx++) {
      const m = msgs[idx];
      if (!m.isOperator) {
        if (earlierInbound.length < 12) {
          earlierInbound.push(m);
        } else {
          omittedInbound = true;
        }
      }
    }
    selected = [...earlierInbound, ...msgs.slice(tailStart)];
  }
  let truncatedText = false;
  const formatted = selected.map((m) => {
    const sanitized = withoutLinksAndKeys(m.text ?? '');
    if (m.truncated || sanitized.length > RECONCILE_COMMS_MAX_MESSAGE_CHARS) {
      if (!m.isOperator || DIRECT_UNANSWERED_ASK_RE.test(sanitized)) {
        truncatedText = true;
      }
    }
    return {
      sender: m.sender,
      operator: m.isOperator,
      ...(m.external !== undefined
        ? { visibility: m.external ? ('external' as const) : ('internal_comment' as const), external: m.external }
        : {}),
      text: sanitized.slice(0, RECONCILE_COMMS_MAX_MESSAGE_CHARS),
    };
  });
  // The model cannot hear a voice note or see a photo, so a WhatsApp chat waiting on one is never its call.
  const unansweredFrom = msgs.findLastIndex(countsAsUserAnswer) + 1;
  const unreadMedia =
    isWhatsAppMacConversation(item.conversationKey) &&
    // A sticker from the user after the last real answer is not one either, so the model never reads it as one.
    msgs.slice(unansweredFrom).some((m) => m.isOperator || hasWhatsAppMedia(m.text ?? ''));
  return {
    complete: !omittedInbound && !truncatedText && !unreadMedia,
    messages: formatted,
  };
}

/** Whether each conversation is still stored, inbound, waiting for a reply, as it was read, and one a plan may read. */
function stillWaiting(store: Store, batch: readonly CommsItem[], may: (item: CommsItem) => boolean): boolean {
  const stored = new Map(store.listComms().map((item) => [item.id, item]));
  return batch.every((sent) => {
    const now = stored.get(sent.id);
    return now?.state === 'needs_reply' && now.direction === 'inbound' && may(now) && now.fullText === sent.fullText &&
      JSON.stringify(now.messages ?? []) === JSON.stringify(sent.messages ?? []);
  });
}

async function reconcileComms({ store, config, settings, signal, permit, mayRead }: TaskContext): Promise<TaskResult> {
  let count = 0;
  const soFar = () => (count ? conversationsCleared(count) : '');
  const pending = new Map<string, Pending[]>();
  for (const item of store.listComms()) {
    if (item.state !== 'needs_reply' || item.direction !== 'inbound') continue;
    const team = config.workspaces.find((ws) => ws.id === item.workspace)?.teamMemberNames;
    const attention = classifyStoredCommsItem(item, namesOf(config), team);
    if (attention.state === 'waiting' && attention.waitReason) {
      if (store.resolveCommsEvent(item, attention.waitReason)) count++;
      continue;
    }
    if (!canLlmResolveComms(item)) continue;
    const evidence = buildReconcileCommsEvidence(item);
    // Never dismiss a conversation when earlier inbound messages or long ask text had to be omitted/clipped.
    if (!evidence.complete) continue;
    const batch = pending.get(item.workspace) ?? [];
    batch.push({ item, evidence });
    pending.set(item.workspace, batch);
  }
  if (!configured(settings)) return ended(soFar(), conversationsCleared(0));
  for (const [workspace, all] of pending) {
    const may = mayRead();
    const entries = all.filter(({ item }) => may(item));
    const team = config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames ?? [];
    for (const batch of inQuestions(entries)) {
      const byId = new Map(batch.map((entry) => [entry.item.id, entry]));
      // Checked before each batch and again right before it starts: a chat removed, answered or
      // disconnected since the run began is never sent.
      const allow = () => {
        const mayNow = mayRead();
        return permit() ?? (stillWaiting(store, batch.map((entry) => entry.item), mayNow) ? null : STOPPED_GONE);
      };
      const before = allow();
      if (before) return ended(soFar(), '', before);
      // Of the colleagues in the settings, only those who are part of these conversations go along.
      const isPart = (member: string) => batch.some(({ item }) =>
        item.messages?.some(({ sender }) => isTeammate(sender, [member])) || item.fullText?.toLowerCase().includes(member.toLowerCase()));
      const result = await runStructuredLlm(config, settings,
        prompt('Return resolvedIds only when the operator or a teammate already answered every pending request publicly to the requester. Internal comments (visibility: "internal_comment") are private team notes NOT sent to the external contact and NEVER answer an external contact question. A question followed by thanks alone remains open.', {
          team: team.filter(isPart), conversations: batch.map(({ item, evidence }) => ({
            id: item.id,
            channel: item.channel,
            messages: evidence.messages,
          })),
        }),
        objectSchema({ resolvedIds: arrayOf(stringSchema) }),
        z.object({ resolvedIds: z.array(z.string().refine((id) => byId.has(id))).max(batch.length) }).strict(), signal, allow);
      if (!result.ok && result.tooLong) continue;
      const stop = afterCall(result, signal, soFar());
      if (stop || !result.ok) return stop!;
      for (const id of result.data.resolvedIds) {
        const entry = byId.get(id)!;
        if (!entry.evidence.complete || !canLlmResolveComms(entry.item)) continue;
        if (store.resolveCommsEvent(entry.item, 'resolved_by_reconciler')) count++;
      }
    }
  }
  return ended(soFar(), conversationsCleared(0));
}

/** Writes nothing without a plan. The panel then shows what is found without one. */
async function summarizeComms({ config, settings, planName, signal, permit, byHand, mayRead, comms }: TaskContext): Promise<TaskResult> {
  if (!comms) return { summary: '' };
  return summarizeWhoWaits(comms, {
    name: planName, id: `${settings.provider} ${settings.model}`, permit, byHand, mayRead: (person) => mayRead()(person), signal,
    ask: (question, schema, validator, allow) => runStructuredLlm(config, settings, question, schema, validator, signal, allow),
  });
}

/** Reads nothing without a plan, and nothing with one that only takes the picked one's place. */
async function readMessages({ config, settings, planName, signal, permit, byHand, isPicked, mayRead, workMessages }: TaskContext): Promise<TaskResult> {
  if (!isPicked) return ended('', '', WAITS_FOR_PICKED);
  if (!workMessages) return { summary: '' };
  return workMessages.readByPlan({
    name: planName, id: `${settings.provider} ${settings.model}`, permit, byHand, mayRead: (row) => mayRead()(row), signal,
    ask: (question, schema, validator, allow) => runStructuredLlm(config, settings, question, schema, validator, signal, allow),
  });
}

/**
 * A check as a question to the model has it. When it was last looked at changes with every pass, and so
 * does a number that runs on in its words, such as the minutes since the last update.
 */
const asAsked = (check: HealthCheck) => JSON.stringify([check.state, check.name, check.summary.replace(/\d+/g, '0')]);

async function triageHealth({ store, config, settings, signal, permit }: TaskContext): Promise<TaskResult> {
  const recovered = resolveRecoveredHealth(store);
  const alerts = new Map<string, AlertCard>();
  const ambiguous = new Map<string, HealthCheck>();
  const signedOut = store.listSubscriptions().filter((s) => s.state === 'signed_out');
  for (const check of store.listHealthChecks()) {
    if (check.state === 'ok' || passesByItself(check)) continue;
    if (check.id === 'wattson:logins' && signedOut.length) continue;
    const kind = alertKind(check);
    if (kind) alerts.set(check.id, alertCard(config, check, kind));
    else if (!isOwnTool(check.id)) ambiguous.set(check.id, check);
  }
  for (const sub of signedOut) {
    const id = `sub-auth:${sub.name}`;
    if (!alerts.has(id)) alerts.set(id, alertCard(config, {
      id, category: 't3', name: sub.name, state: 'broken', summary: '', detail: null, repairHint: null,
      lastCheckedAt: sub.updatedAt, lastSuccessAt: null,
    }));
  }
  let filed = 0;
  for (const card of alerts.values()) if (store.upsertCard(card).isNew) filed++;
  const soFar = () => (filed || recovered ? toolCards(filed, recovered) : '');
  if (configured(settings) && ambiguous.size) {
    /** The checks that still are what the question to the model says of them. */
    const still = () => new Set(store.listHealthChecks().flatMap((now) => {
      const asked = ambiguous.get(now.id);
      return asked && asAsked(now) === asAsked(asked) && now.state !== 'ok' && !passesByItself(now) && !alertKind(now) ? [now.id] : [];
    }));
    const unchanged = () => still().size === ambiguous.size;
    const allow = () => permit() ?? (unchanged() ? null : STOPPED_GONE);
    const before = allow();
    if (before) return ended(soFar(), '', before);
    const result = await runStructuredLlm(config, settings,
      prompt('Flag only confirmed login failures or broken connections. Omit transient limits and informational notices.',
        [...ambiguous.values()].map((c) => ({ id: c.id, state: c.state, summary: excerpt(c.summary) }))),
      objectSchema({ alerts: arrayOf(objectSchema({
        id: stringSchema, kind: { type: 'string', enum: ['auth_grant', 'connector_alert'] },
      })) }),
      z.object({ alerts: z.array(z.object({
        id: z.string().refine((id) => ambiguous.has(id)), kind: z.enum(['auth_grant', 'connector_alert']),
      }).strict()).max(ambiguous.size) }).strict(), signal, allow);
    const stop = afterCall(result, signal, soFar());
    if (stop || !result.ok) return stop!;
    const current = still();
    for (const { id, kind } of result.data.alerts) {
      if (!current.has(id)) continue;
      const check = ambiguous.get(id)!;
      if (store.upsertCard(alertCard(config, check, kind)).isNew) filed++;
    }
  }
  return ended(soFar(), toolCards(0, 0));
}
