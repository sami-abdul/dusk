import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { OpenInT3 } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ApiError } from '@/lib/api';
import { writeScopedDraft } from '@/lib/draft-store';
import { pr11Api } from '@/lib/pr11-api';
import { NoAnswerError } from '@/lib/reach';
import { t3State } from '@/lib/__tests__/t3-state';
import { lastStart } from '../places';
import {
  EMPTY_FORM, finishStart, forgetRunningForTest, joined, pendingStart, PENDING_START_KEY, readDraft, readFailure, readOutcomes, send, startRequest,
  takeBack, writeDraft, type PendingStart, type ThreadForm,
} from '../starts';

const form = (more: Partial<ThreadForm> = {}): ThreadForm => ({
  ...EMPTY_FORM, machineId: 'env-studio', projectId: 'p-app', message: 'Build the winter sale page.', ...more,
});
const start = (more: Partial<PendingStart> = {}): PendingStart => ({
  id: 'ws-1', scope: 'work', environmentId: 'env-studio', form: form(), inWorktree: false, project: 'Northwind app', machine: 'Studio', running: true, ...more,
});
const answer = { ok: true as const, threadId: 'th-1', threadLink: 't3-thread://v2/env-studio/th-1', snapshot: {} as never };
const refusal = (status: number, message: string, before = false) => new ApiError(message, status, true, before);

let request: MockInstance<typeof pr11Api.startThreadWithEffort>;
const [open, assign] = [vi.fn(), vi.fn()];
const kept = new Map<string, string>();

beforeEach(() => {
  kept.clear();
  const storage = {
    get length() { return kept.size; },
    key: (index: number) => [...kept.keys()][index] ?? null,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  vi.stubGlobal('window', { sessionStorage: storage, localStorage: storage, open: open.mockReset(), location: { hostname: 'localhost', assign: assign.mockReset() } });
  for (const kind of ['success', 'warning', 'error'] as const) vi.spyOn(toast, kind).mockReturnValue('shown');
  request = vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValue(answer);
  forgetRunningForTest();
});
afterEach(() => {
  for (const scope of ['all', 'work']) writeDraft(scope, EMPTY_FORM);
  finishStart(start());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('what a start asks of the server', () => {
  it('leaves out what T3 decides', () => {
    expect(startRequest(start())).toEqual({
      environmentId: 'env-studio', projectId: 'p-app', message: 'Build the winter sale page.', title: undefined, clientRequestId: 'ws-1',
    });
  });

  it('names the plan, the worktree and the title that were picked', () => {
    const plan = { providerId: 'codex_studio', model: 'gpt-6-codex', effort: 'high', effortOptionId: 'effort' };
    expect(startRequest(start({ form: form({ title: 'Winter sale', plan }), inWorktree: true }))).toMatchObject({
      title: 'Winter sale', provider: 'codex_studio', model: 'gpt-6-codex', effort: 'high', effortOptionId: 'effort', worktree: 'HEAD', branch: undefined,
    });
    expect(startRequest(start({ form: form({ worktreeRef: 'release', branchName: 'feat/sale' }), inWorktree: true }))).toMatchObject({ worktree: 'release', branch: 'feat/sale' });
    expect(startRequest(start({ form: form({ worktreeRef: 'release', branchName: 'feat/sale' }) }))).not.toHaveProperty('worktree');
  });

  it('says of a further try that the thread is not in T3 only where the server cannot see that itself', () => {
    expect(startRequest(start(), true)).toEqual(startRequest(start()));
    const throughCommand = start({ environmentId: undefined, machine: null });
    expect(startRequest(throughCommand)).not.toHaveProperty('confirmNotDelivered');
    expect(startRequest(throughCommand, true)).toMatchObject({ clientRequestId: 'ws-1', confirmNotDelivered: true });
  });
});

describe('what a failure says', () => {
  const mayHaveArrived = Object.assign(refusal(502, 'T3 did not answer.'), { outcome: { repeat: false, mayHaveArrived: true } });
  it.each<[string, unknown, boolean, boolean]>([
    ['nothing was sent', refusal(503, 'Studio is offline.', true), true, false],
    ['the project is gone', refusal(404, 'That project is gone from T3.'), true, false],
    ['the server said no in a good answer', refusal(200, 'The thread did not start.'), true, false],
    ['T3 may have taken it', mayHaveArrived, false, false],
    ['it went out before', refusal(409, 'This start went out already.'), false, true],
    ['the server broke', refusal(500, 'Something went wrong.'), false, false],
    ['a proxy gave up', new ApiError('HTTP 504', 504, false), false, false],
    ['the answer names no thread', new ApiError('Dusk did not say which thread it started.', 200, false), false, false],
    ['nobody answered', new NoAnswerError(new TypeError('Failed to fetch')), false, false],
    ['the browser gave up', new TypeError('Failed to fetch'), false, false],
  ])('when %s', (_name, error, refused, twice) => {
    expect(readFailure(error)).toMatchObject({ refused, twice });
    expect(readFailure(error).why).toMatch(/^[A-Z].*\.$/);
  });

  it.each<[string, unknown, boolean, boolean]>([
    ['the browser was signed out', refusal(401, 'Sign in again.'), false, false],
    ['the disk is full', refusal(503, 'Local storage could not save the request reservation.', true), false, false],
    ['something in between said no', refusal(403, 'Forbidden.'), false, false],
    ['T3 made no thread', refusal(502, 'T3 has no branch “release”.', true), true, false],
    ['only the person can say whether that one worked', Object.assign(refusal(409, 'An earlier try may have started it already.'), { outcome: mayHaveArrived.outcome }), false, false],
    ['the t3 command ran for it', refusal(409, 'This start went out already.'), false, true],
  ])('of a try after one that may have worked, when %s', (_name, error, refused, twice) => {
    expect(readFailure(error, true)).toMatchObject({ refused, twice });
  });
});

describe('the text of a start', () => {
  it('is one text with another that was kept meanwhile, the older one first', () => {
    const older = form({ message: 'Build the page.' });
    expect(joined(older, null)).toEqual({ title: '', message: 'Build the page.' });
    expect(joined(older, form({ title: 'Banner', message: ' And a banner. ' }))).toEqual({ title: 'Banner', message: 'Build the page.\n\nAnd a banner.' });
    expect(joined({ ...older, title: 'Winter' }, form({ title: 'Banner', message: '' }))).toEqual({ title: 'Winter', message: 'Build the page.\n\nBanner' });
  });

  it('goes back to the window with the same ID when it may run, and stands below a text kept meanwhile', () => {
    expect(takeBack(start(), true)).toEqual(form({ startId: 'ws-1' }));
    expect(takeBack(start(), false)).toEqual(form());
    expect(takeBack(start({ environmentId: undefined }), true)).toEqual(form());
    // It went over the connection before, so the server knows of that one and asks the person before the `t3` command runs.
    expect(takeBack(start({ environmentId: undefined, further: true }), true)).toEqual(form({ startId: 'ws-1' }));
    expect(takeBack(start({ environmentId: undefined, further: true, twice: true }), true)).toEqual(form());
    writeDraft('work', form({ message: 'Fix the footer.' }));
    expect(takeBack(start(), true)).toEqual(form({ message: 'Fix the footer.\n\nBuild the winter sale page.' }));
    expect(readDraft('work')?.message).toBe('Fix the footer.\n\nBuild the winter sale page.');
  });

  it('is forgotten once the thread runs, but not another one kept meanwhile', () => {
    writeDraft('work', form());
    finishStart(start());
    expect(readDraft('work')).toBeNull();
    writeDraft('work', form({ message: 'Fix the footer.' }));
    finishStart(start());
    expect(readDraft('work')?.message).toBe('Fix the footer.');
  });

  it('survives in the shape an older version kept it', () => {
    writeDraft('work', { projectId: 'p-app', title: 'Winter sale', message: 'Build it.', selectedSub: 'codex_studio', model: 'gpt-6', branchName: 'feat/sale' } as unknown as ThreadForm);
    expect(readDraft('work')).toMatchObject({ projectId: 'p-app', title: 'Winter sale', message: 'Build it.', branchName: 'feat/sale', plan: null, useWorktree: null });
    // It wrote down `main` beside a box that nobody had ticked.
    writeDraft('work', { projectId: 'p-app', title: '', message: 'Build it.', useWorktree: false, worktreeRef: 'main' } as unknown as ThreadForm);
    expect(readDraft('work')).toMatchObject({ useWorktree: null, worktreeRef: '' });
    writeDraft('work', { projectId: 'p-app', title: '', message: 'Build it.', useWorktree: true, worktreeRef: 'main' } as unknown as ThreadForm);
    expect(readDraft('work')).toMatchObject({ useWorktree: true, worktreeRef: 'main' });
    writeDraft('work', form({ useWorktree: false, worktreeRef: 'main' }));
    expect(readDraft('work')).toMatchObject({ useWorktree: false, worktreeRef: 'main' });
  });
});

describe('a start whose window is closed', () => {
  it('is known before the request goes out, and only one goes at a time', async () => {
    let finish = (_answer: typeof answer) => {};
    request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const running = send(start(), () => {});
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: true });
    expect(kept.has(PENDING_START_KEY)).toBe(true);
    expect(readDraft('work')).toEqual(form());
    await send(start({ id: 'ws-2' }), () => {});
    expect(request).toHaveBeenCalledTimes(1);
    finish(answer);
    await running;
    expect(pendingStart()).toBeNull();
    expect(readDraft('work')).toBeNull();
    // Only where it started stays in the browser, and nothing that the person wrote.
    expect([...kept]).toEqual([['ci.last-start', '{"machineId":"env-studio","projectId":"p-app"}']]);
    expect(lastStart()).toEqual({ machineId: 'env-studio', projectId: 'p-app' });
  });

  it('says in a notice that it runs, and opens it in T3 as every other button does, where that is possible from here', async () => {
    const notice = async (threadLink: string, change: Partial<OpenInT3> = {}) => {
      request.mockResolvedValue({ ...answer, threadLink, snapshot: { t3: t3State(change) } as never });
      await send(start(), () => {});
      const [title, options] = vi.mocked(toast.success).mock.lastCall as unknown as [string, { description: string; action?: { label: string; onAction: () => void } }];
      expect([title, options.description]).toEqual(['Thread started', 'Northwind app on Studio']);
      options.action?.onAction();
      return options.action?.label;
    };
    expect(await notice('t3-thread://v2/studio/th-1')).toBe('Open in T3');
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:3773/linked/laptop/studio/th-1', '_blank', 'noopener,noreferrer');
    expect(await notice('t3-thread://v2/laptop/th-1', { app: true })).toBe('Open in T3');
    expect(assign).toHaveBeenCalledWith('t3code://threads/laptop/th-1');
    expect(await notice('t3-thread://v2/studio/th-1', { machines: {} })).toBeUndefined();
  });

  it('says why T3 refused it, and keeps the text', async () => {
    request.mockRejectedValue(refusal(409, 'T3 has no branch “release”.', true));
    await send(start(), () => {});
    expect(toast.error).toHaveBeenCalledWith('The thread did not start', { description: 'T3 has no branch “release”. Your text is kept.' });
    expect(readDraft('work')).toEqual(form());
    expect(pendingStart()).toBeNull();
  });

  it('stays open while nobody knows how it ended', async () => {
    request.mockRejectedValue(new NoAnswerError(new TypeError('Failed to fetch')));
    await send(start(), () => {});
    expect(toast.warning).toHaveBeenCalledWith('It is not known whether the thread started', { description: expect.stringMatching(/Open the new thread window to go on\.$/) });
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: false, twice: false, why: 'Dusk is not running.' });
    // The browser calls a request off when its page is left, which looks the same. The next page cannot tell the two apart.
    forgetRunningForTest();
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: false });
    expect(pendingStart()?.why).toBeUndefined();
  });

  it('stays open when a further try never got as far as T3', async () => {
    request.mockRejectedValue(refusal(401, 'Sign in again.'));
    await send(start(), () => {}, true);
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: false });
    await send(start({ further: true }), () => {});
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: false });
    await send(start({ environmentId: undefined, machine: null, further: true }), () => {});
    expect(pendingStart()).toMatchObject({ id: 'ws-1', running: false });
    // Through the `t3` command the person has looked in T3 before the further try.
    await send(start({ environmentId: undefined, machine: null }), () => {}, true);
    expect(pendingStart()).toBeNull();
  });

  it('stays open when an older version did not know how it ended', async () => {
    const payload = {
      workspace: 'work', projectId: 'p-app', title: 'Winter sale', prompt: 'Build it.', provider: 'codex_laptop', model: 'gpt-6-codex', effort: 'high',
      effortOptionId: 'effort', useWorktree: false, worktree: 'main', branch: '',
    };
    const keep = (more: object) => writeScopedDraft(PENDING_START_KEY, JSON.stringify({ clientRequestId: 'old-1', status: 'uncertain', payload, ...more }), 'v1');
    keep({});
    const old = pendingStart()!;
    expect(old).toMatchObject({ id: 'old-1', scope: 'work', running: false, form: { projectId: 'p-app', message: 'Build it.', useWorktree: null, worktreeRef: '' } });
    // It went through the `t3` command, so a further try goes the same way with the same ID and plan, once the person has looked in T3.
    expect(old.environmentId).toBeUndefined();
    await send(old, () => {}, true);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      clientRequestId: 'old-1', confirmNotDelivered: true, environmentId: undefined, title: 'Winter sale', provider: 'codex_laptop', model: 'gpt-6-codex', effort: 'high',
    }));
    expect(pendingStart()).toBeNull();
    keep({ duplicateConflict: true, payload: { ...payload, workspace: undefined, provider: 'default', useWorktree: true } });
    expect(pendingStart()).toMatchObject({ scope: 'all', twice: true, inWorktree: true, form: { plan: null, useWorktree: true, worktreeRef: 'main' } });
  });

  it('tells an open window in place of a notice', async () => {
    const seen = vi.fn(() => true);
    const leave = readOutcomes(seen);
    request.mockRejectedValue(refusal(409, 'T3 has no branch “release”.', true));
    await send(start(), () => {});
    leave();
    expect(seen).toHaveBeenCalledWith({ kind: 'refused', why: 'T3 has no branch “release”.', form: form() });
    expect(toast.error).not.toHaveBeenCalled();
  });
});
