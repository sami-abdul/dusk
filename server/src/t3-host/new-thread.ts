import { isDeepStrictEqual } from 'node:util';
import type { T3Project } from '@dusk/shared/types';
import { readT3Options } from '../actions/t3-dispatch.js';
import { isEffort } from '../services/provider-catalog.js';
import { planWindows, type T3ProviderLimits } from './provider-limits.js';
import type { StartIds } from './reply-ids.js';
import type { ModelSelection, NewThreadChoices, NewThreadSettings, Project, ShellThread } from './types.js';

/*
 * A new thread on a machine: what its T3 would pick for one, and the command that starts it. Everything
 * the person did not pick is as T3 does it there, so a thread started from here is no other than one
 * started in T3.
 */

/** `orchestration.launchThread`, as far as this app uses it. */
export interface Launch {
  commandId: string;
  threadId: string;
  creationSource: 'web';
  projectId: string;
  title: string;
  /** T3 finds a title of its own once it has read the message. */
  generateTitle?: true;
  modelSelection: ModelSelection;
  runtimeMode: string;
  interactionMode: 'default';
  workspaceStrategy: { type: 'root' } | { type: 'worktree'; baseRef: string; branch?: string; startFromOrigin?: boolean };
  initialMessage: { messageId: string; text: string; attachments: [] };
}

/** A plan, a model and what is set of it, such as the effort, as the page names them. */
export interface PickedPlan {
  provider: string;
  model: string;
  options?: Readonly<Record<string, string>>;
}

/** What the person asked for. */
export interface NewThread {
  projectId: string;
  message: string;
  title?: string;
  /** Left out when T3 picks the plan. */
  plan?: PickedPlan;
  /** Where a worktree of its own starts, such as a branch, or `HEAD` for the one the project is on. Without it the thread works in the project's folder. */
  worktree?: string;
  branch?: string;
}

/** What a new thread on one machine goes by. */
export interface MachineSetup {
  settings: NewThreadSettings;
  /** T3's plans there, by their ID. */
  plans: ReadonlyMap<string, T3ProviderLimits>;
  /** The plan for a project without one: that of the person's last thread there, as in T3's own window, or else the first that can run. */
  usual: ModelSelection | null;
}

/** Whether T3 would start a thread on a plan now, as far as it said. */
const runs = (plan: T3ProviderLimits | undefined): plan is T3ProviderLimits => plan !== undefined && plan.enabled !== false
  && plan.installed !== false && plan.auth !== 'unauthenticated' && plan.status !== 'error' && plan.status !== 'disabled';

const isFull = (plan: T3ProviderLimits, now: number) => planWindows(plan, now).windows.some((w) => w.usedPercent >= 100);

export function setupOf(settings: NewThreadSettings, providers: readonly T3ProviderLimits[], threads: Iterable<ShellThread>): MachineSetup {
  const plans = new Map(providers.map((plan) => [plan.instanceId, plan]));
  let last: ShellThread | null = null;
  for (const thread of threads) {
    if (runs(plans.get(thread.providerInstanceId)) && (!last || thread.updatedAt > last.updatedAt)) last = thread;
  }
  const first = providers.find((plan) => runs(plan) && plan.models?.length);
  const usual = last ? { instanceId: last.providerInstanceId, ...last.modelSelection }
    : first ? { instanceId: first.instanceId, model: first.models![0].id } : null;
  return { settings, plans, usual };
}

/** What T3 is set to for one project: what is set for it alone, then what its own row says, then what is set for all. */
function choicesFor({ settings, plans }: MachineSetup, project: Project): NewThreadChoices {
  const own = settings.projectSettingsOverrides?.[project.id] ?? {};
  const row: Partial<Project> = settings.projectSettingsFolded ? {} : project;
  const plan = own.defaultModelSelection !== undefined ? own.defaultModelSelection : row.defaultModelSelection ?? undefined;
  return {
    // An empty choice for the project means none. One for a plan that is turned off does not count.
    defaultModelSelection: plan === undefined || (plan && plans.get(plan.instanceId)?.enabled === false) ? settings.defaultModelSelection : plan,
    fallbackModelSelection: own.fallbackModelSelection !== undefined ? own.fallbackModelSelection : settings.fallbackModelSelection,
    defaultRuntimeMode: own.defaultRuntimeMode ?? settings.defaultRuntimeMode,
    defaultThreadEnvMode: own.defaultThreadEnvMode ?? row.defaultThreadEnvMode ?? settings.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: own.newWorktreesStartFromOrigin ?? settings.newWorktreesStartFromOrigin,
  };
}

/**
 * The plan, the model and its choices that T3 picks for a new thread: the one set there, or the one set to stand in
 * for it while it is full. Null when nothing can run.
 */
export function planFor(machine: MachineSetup, project: Project, now: number): ModelSelection | null {
  const { plans, usual } = machine;
  const { defaultModelSelection: set, fallbackModelSelection: other } = choicesFor(machine, project);
  const plan = set ? plans.get(set.instanceId) : undefined;
  if (!set || (plans.size > 0 && (!plan || plan.enabled === false))) return usual;
  const standIn = other ? plans.get(other.instanceId) : undefined;
  return other && plan && isFull(plan, now) && runs(standIn) && !isFull(standIn, now) ? other : set;
}

/** A project as the page lists it, with what T3 would pick there. */
export function listedProject(machine: MachineSetup | null, project: Project, workspace: string, environmentId: string, now: number): T3Project {
  const plan = machine && planFor(machine, project, now);
  // The page shows the choices that are words, such as the effort.
  const options = readT3Options(plan?.options);
  return {
    id: project.id, title: project.title, workspace, environmentId,
    defaultProvider: plan?.instanceId ?? null, defaultModel: plan?.model ?? null, ...(options ? { defaultOptions: options } : {}),
    ...(machine && choicesFor(machine, project).defaultThreadEnvMode === 'worktree' ? { worktree: true as const } : {}),
  };
}

/** From asking for everything to asking for nothing, as T3 orders them. */
const FREEDOMS = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];

/**
 * How much the agent may do without asking. A plan that does not know what T3 is set to gets the most freedom it
 * knows that is not more than that, and otherwise asks for everything, as in T3.
 */
export function freedomFor(set: string, known: readonly string[] | undefined): string {
  if (!known?.length || known.includes(set)) return set;
  const allowed = FREEDOMS.slice(0, FREEDOMS.indexOf(set) + 1).filter((freedom) => known.includes(freedom));
  return allowed.at(-1) ?? FREEDOMS[0];
}

/** T3's own command cuts a title here. */
const TITLE_LENGTH = 80;
const firstLine = (text: string) => [...(text.split('\n').find((line) => line.trim()) ?? text).trim()].slice(0, TITLE_LENGTH).join('').trim();

/**
 * The command that starts a thread, or null when T3 did not say how much an agent may do there: this app never picks
 * that itself. `plan` is the one the person or T3 picked.
 */
export function launchOf(asked: NewThread, plan: ModelSelection, ids: StartIds, project: Project, machine: MachineSetup): Launch | null {
  const choices = choicesFor(machine, project);
  if (!choices.defaultRuntimeMode) return null;
  const title = asked.title?.trim();
  const { worktree, branch } = asked;
  return {
    commandId: ids.commandId, threadId: ids.threadId, creationSource: 'web', projectId: asked.projectId,
    title: title || firstLine(asked.message), ...(title ? {} : { generateTitle: true as const }),
    modelSelection: plan,
    runtimeMode: freedomFor(choices.defaultRuntimeMode, machine.plans.get(plan.instanceId)?.freedoms),
    interactionMode: 'default',
    workspaceStrategy: worktree
      ? { type: 'worktree', baseRef: worktree, ...(branch ? { branch } : {}), startFromOrigin: choices.newWorktreesStartFromOrigin }
      : { type: 'root' },
    initialMessage: { messageId: ids.messageId, text: asked.message, attachments: [] },
  };
}

const choicesIn = (options: unknown): { id: string; value?: unknown }[] => (Array.isArray(options) ? options.filter((one) => typeof one?.id === 'string') : []);

/** Whether the page shows this choice of a plan: the effort, and whatever a person picked. */
const isShown = (id: string, options: object) => isEffort(id) || Object.hasOwn(options, id);

/** Whether this is the plan and the model a person picked, and all the page shows of it is what they picked. */
export const isPicked = ({ provider, model, options = {} }: PickedPlan, plan: ModelSelection): boolean =>
  plan.instanceId === provider && plan.model === model
  && isDeepStrictEqual(Object.fromEntries(choicesIn(plan.options).flatMap(({ id, value }) => (isShown(id, options) ? [[id, value]] : []))), options);

/**
 * The plan a person picked, as T3 names it. T3 puts it in place of all that was set, so `before` is what a thread had on
 * this model: what no page shows of it, such as the fast mode, stays. An effort goes when they picked none.
 */
export const pickedPlan = ({ provider, model, options = {} }: PickedPlan, before?: unknown): ModelSelection => ({
  instanceId: provider, model, options: [
    ...choicesIn(before).filter(({ id }) => !isShown(id, options)),
    ...Object.entries(options).map(([id, value]) => ({ id, value })),
  ],
});

/**
 * What T3 says when it made no thread, in words the person can act on, or null for a sentence that is not known here.
 * T3's own names folders, so it is only read, and what it is about is said with the words the person gave.
 */
export function refusalOf(said: string, { worktree, branch }: Pick<NewThread, 'worktree' | 'branch'>, project: string): string | null {
  if (/^Base ref /.test(said)) return `${project} has no branch or commit “${worktree}”. Pick another one to start from.`;
  if (!branch && /^Branch .* (?:already exists|cannot be created)/.test(said)) {
    return `T3 picked a branch name that ${project} cannot take. Name the new branch yourself under More options.`;
  }
  if (/^Branch .* already exists/.test(said)) return `${project} already has a branch “${branch}”. Pick another name.`;
  if (/^Branch .* cannot be created/.test(said)) return `${project} has a branch that “${branch}” cannot stand beside. Pick another name.`;
  if (/^Project .* is not a Git repository/.test(said) || /^Git cannot use the repository/.test(said)) {
    return `Git cannot give ${project} a worktree. Start the thread in the project's folder.`;
  }
  if (/^Provider instance .* is disabled/.test(said)) return `That plan is turned off for ${project}. Pick another one.`;
  // Only the `t3` command says these. A start over a connection names its plan.
  if (/^Pass modelSelection\b/.test(said)) return `T3 has no plan set for ${project}. Pick one.`;
  if (/^No running T3 Code server\b/.test(said)) return 'T3 is not running. Open it, then try again.';
  return null;
}

/** Why T3 on a machine made no thread, or null when it gave no reason that is known here. Then it may have made one. */
export const whyNotStarted = (said: string | undefined, asked: NewThread, project: string, machine: string): string | null =>
  refusalOf(said ?? '', asked, `${project} on ${machine}`);
