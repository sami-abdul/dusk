import { safeT3Link } from '@/components/inbox/SecretRequestBanner';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ApiError, failureText, isValidDashboardSnapshot } from '@/lib/api';
import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { openThread } from '@/lib/environments-api';
import { pr11Api } from '@/lib/pr11-api';
import type { ModelEffortSelection } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';
import { keepLastStart, type Target } from './places';

/*
 * What the window for a new thread remembers while it is closed: the text typed for each workspace, and the
 * start whose outcome nobody knows yet. Both also survive the page being loaded again.
 */

/** What stands in the window. The machine and the project are empty until one is picked or a word is typed. */
export interface ThreadForm extends Target {
  title: string;
  message: string;
  /** Null leaves the plan, the model and the effort to T3. */
  plan: ModelEffortSelection | null;
  /** Null is as T3 is set for the project. */
  useWorktree: boolean | null;
  /** Where the worktree starts, and the name of its branch. Empty is the branch the project is on, and a name T3 picks. */
  worktreeRef: string;
  branchName: string;
  /** The ID of a start with exactly this form that may have worked. It goes out with the same one, so it stays one thread. */
  startId?: string;
}

export const EMPTY_FORM: ThreadForm = {
  machineId: '', projectId: '', title: '', message: '', plan: null, useWorktree: null, worktreeRef: '', branchName: '',
};

/** A start until its outcome is known. There is one at a time. */
export interface PendingStart {
  /** Made with the press. T3 makes one thread of all that go out with the same one. */
  id: string;
  /** The workspace the window was open for. Its text is kept under it. */
  scope: string;
  /** The machine, when it goes over the connection to it. Otherwise it goes through this computer's `t3` command. */
  environmentId?: string;
  /** What stood in the window. It goes back there when no thread came of it. */
  form: ThreadForm;
  /** Whether it goes into a worktree: what the box showed, also when nobody had touched it. */
  inWorktree: boolean;
  /** Their names, also for when the lists do not have them any more. */
  project: string;
  machine: string | null;
  running: boolean;
  /** One with this ID went out over a connection before, and may have worked. */
  further?: boolean;
  /** Why the outcome is not known. Missing when the page was loaded again since. */
  why?: string;
  /** The `t3` command was called for it before, and the server does not call it a second time. */
  twice?: boolean;
}

export type Outcome =
  | { kind: 'started' }
  /** No thread came of it. The form is the text to go on with. */
  | { kind: 'refused'; why: string; form: ThreadForm }
  | { kind: 'unknown'; start: PendingStart };

export const hasText = ({ title, message }: Pick<ThreadForm, 'title' | 'message'>) => Boolean(title.trim() || message.trim());

const draftKey = (scope: string) => scopedDraftKey(scope === 'all' ? 'global' : scope, 'new-workstream', 'modal');
export const PENDING_START_KEY = scopedDraftKey('global', 'new-workstream', 'pending-launch');
const VERSION = 'v1';

function read<T>(key: string): Partial<T> | null {
  try {
    const kept: unknown = JSON.parse(readScopedDraft(key, VERSION)?.value ?? 'null');
    return kept && typeof kept === 'object' ? kept : null;
  } catch {
    return null;
  }
}

/** The window before this one kept a box that nobody had ticked as the person's own, with `main` as the branch to start from. */
const untouched = (form: ThreadForm): ThreadForm => (form.useWorktree ? form : { ...form, useWorktree: null, worktreeRef: '' });

export function readDraft(scope: string): ThreadForm | null {
  const kept = read<ThreadForm>(draftKey(scope));
  if (!kept) return null;
  const form = { ...EMPTY_FORM, ...kept };
  if (!hasText(form)) return null;
  // That window knew no machines.
  return kept.machineId === undefined ? untouched(form) : form;
}

/** Keeps a form with its text. One without any keeps nothing. */
export function writeDraft(scope: string, form: ThreadForm): void {
  if (hasText(form)) writeScopedDraft(draftKey(scope), JSON.stringify(form), VERSION);
  else clearDraft(scope);
}

export const clearDraft = (scope: string) => clearScopedDraft(draftKey(scope));

/** The start this page waits for now. */
let runningId: string | null = null;
/** Why this page does not know how a start ended. It is not kept, because a page that is being left fails as one without a connection does. */
let unclear: Pick<PendingStart, 'id' | 'why'> | null = null;

/** What the window before this one kept of a start. All of them went through this computer's `t3` command. */
interface EarlierStart {
  clientRequestId: string;
  duplicateConflict?: boolean;
  payload: {
    workspace?: string; projectId: string; title: string; prompt: string;
    provider: string; model: string; effort: string | null; effortOptionId: string | null;
    useWorktree: boolean; worktree: string; branch: string;
  };
}

function fromEarlier({ clientRequestId, duplicateConflict, payload }: EarlierStart): PendingStart {
  const { workspace, projectId, title, prompt, provider, model, effort, effortOptionId, useWorktree, worktree, branch } = payload;
  return {
    id: clientRequestId, scope: workspace || 'all', project: 'The project you picked', machine: null, running: false, twice: duplicateConflict,
    inWorktree: useWorktree,
    form: untouched({
      ...EMPTY_FORM, projectId, title, message: prompt, useWorktree, worktreeRef: worktree, branchName: branch,
      plan: provider === 'default' ? null : { providerId: provider, model, effort, effortOptionId },
    }),
  };
}

export function pendingStart(): PendingStart | null {
  const kept = read<PendingStart & EarlierStart>(PENDING_START_KEY);
  const start = kept?.payload ? fromEarlier(kept as EarlierStart) : kept as PendingStart | null;
  if (!start?.id || !start.form) return null;
  return { ...start, running: start.id === runningId, why: unclear?.id === start.id ? unclear.why : undefined };
}

export const forgetPendingStart = () => clearScopedDraft(PENDING_START_KEY);
const keepPendingStart = (start: PendingStart) => writeScopedDraft(PENDING_START_KEY, JSON.stringify({ ...start, why: undefined }), VERSION);

/**
 * One text out of two for the same window, the older one first. When both have a title, the newer one goes
 * below the older text.
 */
export function joined(older: ThreadForm, newer: ThreadForm | null): Pick<ThreadForm, 'title' | 'message'> {
  const titled = Boolean(older.title.trim());
  return {
    title: titled ? older.title : newer?.title ?? '',
    message: [older.message, titled && newer?.title.trim(), newer?.message.trim()].filter(Boolean).join('\n\n'),
  };
}

/** The other text kept where a start came from: one that Undo brought back while the start was on its way. */
function otherDraft({ scope, form }: PendingStart): ThreadForm | null {
  const kept = readDraft(scope);
  return kept && (kept.title !== form.title || kept.message !== form.message) ? kept : null;
}

/** The thread is there, so its text is done with. */
export function finishStart(start: PendingStart): void {
  forgetPendingStart();
  if (!otherDraft(start)) clearDraft(start.scope);
}

/** Gives the text of a start back to the window. `mayRun` says that it may have worked after all. */
export function takeBack(start: PendingStart, mayRun: boolean): ThreadForm {
  forgetPendingStart();
  const other = otherDraft(start);
  const form = other ? { ...start.form, ...joined(other, start.form) }
    // The `t3` command knows no IDs, so there the same one only gets a refusal. One that went over a connection before is
    // still known to the server, which has the person look in T3 before that command runs for it.
    : { ...start.form, ...(mayRun && (start.environmentId || (start.further && !start.twice)) ? { startId: start.id } : {}) };
  writeDraft(start.scope, form);
  return form;
}

export const newStartId = () =>
  `ws-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;

/** What goes to the server for a start. `again` is a further try, after the person looked in T3 where that is needed. */
export function startRequest({ id, environmentId, form, inWorktree }: PendingStart, again = false) {
  const { projectId, message, title, plan, worktreeRef, branchName } = form;
  return {
    environmentId, projectId, message, title: title || undefined, clientRequestId: id,
    ...(plan ? { provider: plan.providerId, model: plan.model, effort: plan.effort, effortOptionId: plan.effortOptionId } : {}),
    ...(inWorktree ? { worktree: worktreeRef || 'HEAD', branch: branchName || undefined } : {}),
    ...(again && !environmentId ? { confirmNotDelivered: true } : {}),
  };
}

/**
 * What a failed start says: that no thread came of it, or that nobody knows. After an earlier try that may have
 * worked, a `further` one only settles it when the server got as far as T3. A browser that was signed out meanwhile,
 * or a full disk, says nothing of that first try.
 */
export function readFailure(err: unknown, further = false): { refused: boolean; twice: boolean; why: string } {
  const why = failureText(err);
  if (!(err instanceof ApiError)) return { refused: false, twice: false, why };
  const { status, dispatchFailedBeforeDelivery, outcome, isServerJsonError } = err;
  if (dispatchFailedBeforeDelivery) return { refused: !further || status !== 503, twice: false, why };
  if (outcome?.mayHaveArrived) return { refused: false, twice: false, why };
  const said = (status >= 400 && status < 500) || (status === 200 && isServerJsonError);
  return { refused: said && !further && status !== 409, twice: status === 409, why };
}

type Reader = (outcome: Outcome) => boolean;
const readers = new Set<Reader>();

/** Hands every outcome to the window, which answers whether the person sees it there. If not, a notice says it. */
export function readOutcomes(reader: Reader): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}

/** Forgets what this page knows of a running start, as loading it again does. */
export function forgetRunningForTest(): void {
  runningId = null;
  unclear = null;
  readers.clear();
}

/** Sends a start and settles it, whether the window is still open by then or not. */
export async function send(start: PendingStart, onSnapshot: (state: DashboardSnapshot) => void, again = false): Promise<void> {
  if (runningId) return;
  runningId = start.id;
  // Kept before it goes out, so a page that is loaded again still knows of it.
  keepPendingStart(start);
  if (!again) writeDraft(start.scope, start.form);

  const { answer, error } = await pr11Api.startThreadWithEffort(startRequest(start, again))
    .then((said) => ({ answer: said, error: null }), (err: unknown) => ({ answer: null, error: err }));
  runningId = null;

  if (answer) {
    finishStart(start);
    keepLastStart(start.form);
    if (isValidDashboardSnapshot(answer.snapshot)) onSnapshot(answer.snapshot);
    const link = safeT3Link(openThread(answer.threadLink ?? '', { linkOut: answer.linkOut }));
    toast.success('Thread started', {
      description: start.machine ? `${start.project} on ${start.machine}` : start.project,
      duration: 10_000,
      ...(link ? { action: { label: 'Open in T3', onAction: () => void window.open(link, '_blank', 'noopener,noreferrer') } } : {}),
    });
    tell({ kind: 'started' });
    return;
  }

  const { refused, twice, why } = readFailure(error, Boolean(start.further || (start.environmentId && again)));
  if (refused) {
    if (!tell({ kind: 'refused', why, form: takeBack(start, false) })) {
      toast.error('The thread did not start', { description: `${why} Your text is kept.` });
    }
    return;
  }
  const open: PendingStart = { ...start, running: false, why, twice };
  unclear = open;
  keepPendingStart(open);
  if (!tell({ kind: 'unknown', start: open })) {
    toast.warning('It is not known whether the thread started', { description: `${why} Open the new thread window to go on.` });
  }
}

function tell(outcome: Outcome): boolean {
  let seen = false;
  for (const reader of [...readers]) seen = reader(outcome) || seen;
  return seen;
}
