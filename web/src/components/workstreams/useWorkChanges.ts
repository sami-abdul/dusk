import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ApiError } from '@/lib/api';
import { errorWords } from '@/lib/comms-words';
import { undoWorkstreams } from '@/lib/found-workstreams-api';
import type { WorkstreamsAnswer } from '@/lib/types';
import type { WorkChange, WorkEdit } from '@/lib/workstreams-changes';
import type { Commit, FoundWork } from './useFoundWork';

/** One note at a time: the next change takes the place of the last, and so does its way back. */
const NOTE = 'workstreams';
const NOTE_MS = 9_000;

/** What a change says once it is done or refused. */
export interface WorkNote {
  title: string;
  description?: string;
  refused: boolean;
  /** Takes the change back, or tries that again. Missing when it cannot be. */
  undo?: () => void;
}

function showNote(note: WorkNote | null): void {
  if (!note) return void toast.dismiss(NOTE);
  const { title, description, refused, undo } = note;
  if (refused) toast.error(title, { id: NOTE, description, action: undo && { label: 'Try again', onAction: undo } });
  else toast.success(title, { id: NOTE, duration: NOTE_MS, description, action: undo && { label: 'Undo', onAction: undo } });
}

/** A change that can still be taken back. */
interface Done {
  token: string;
  undone?: () => void;
}

/** The newest change, while the server has yet to answer it. */
interface Going {
  /** Null when it was refused, or cannot be taken back. */
  done: Promise<Done | null>;
  /** The person has taken it back already. */
  taken: boolean;
}

export interface WorkChanges {
  /** The list with every change in it that the server has yet to answer. */
  answer: WorkstreamsAnswer;
  /** Resolves with the error when the server refused it, or else with null. */
  make: (change: WorkChange) => Promise<unknown>;
  /** Takes the last change back. False when there is none. */
  undo: () => boolean;
}

/**
 * What a person changes. It shows at once, goes away again when the server refuses it, and one press takes it back.
 * `onNote` gets what there is to say, or null when nothing is, for a place where nobody would reach a toast.
 */
export function useWorkChanges(
  work: Pick<FoundWork, 'change' | 'again'> & { answer: WorkstreamsAnswer }, commit: RefObject<Commit | null>, onNote: (note: WorkNote | null) => void = showNote,
): WorkChanges {
  const { answer: known, change: post, again } = work;
  const [pending, setPending] = useState<readonly { key: number; edit: WorkEdit }[]>([]);
  const serial = useRef(0);
  /** They go one after the other, because each answer is the whole list. */
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const last = useRef<Done | null>(null);
  const newest = useRef<Going | null>(null);
  const say = useRef(onNote);
  say.current = onNote;
  const answer = useMemo(() => pending.reduce((list, { edit }) => edit(list), known), [known, pending]);

  const takeBack = useCallback(async (own: Done | Promise<Done | null>): Promise<void> => {
    last.current = null;
    let done: Done | null = null;
    // In line at once, so that a change that follows waits for it
    const turn = line.current.then(async () => {
      done = await own;
      if (done) await post(() => undoWorkstreams(done!.token), done.undone);
      return done !== null;
    });
    line.current = turn.catch(() => {});
    try {
      if (await turn) say.current(null);
    } catch (error) {
      // It may still work once the server answers again, unless another change came in between
      const later = !(error instanceof ApiError && error.status === 404) && last.current === null ? done : null;
      last.current ??= later;
      say.current({ title: 'This could not be taken back', description: errorWords(error), refused: true, undo: later ? () => void takeBack(later) : undefined });
      again();
    }
  }, [again, post]);

  const make = useCallback(async ({ send, edit, also, said, refused, arrived, undone }: WorkChange) => {
    const key = ++serial.current;
    const draw = (change: () => void) => (commit.current ? commit.current(change) : change());
    const settle = () => setPending((now) => now.filter((one) => one.key !== key));
    if (edit || also) {
      draw(() => {
        if (edit) setPending((now) => [...now, { key, edit }]);
        also?.();
      });
    }
    const turn = line.current.then(() => post(send, (changed) => {
      settle();
      arrived?.(changed);
    }));
    const going: Going = { done: turn.then(({ undo }) => (undo ? { token: undo, undone } : null), () => null), taken: false };
    line.current = going.done;
    newest.current = going;
    try {
      await turn;
      const done = await going.done;
      // Its way back is in line already, and says how that went
      if (going.taken) return null;
      last.current = done;
      // Without one of its own the note of the change before leaves too, because its press would take back this one
      say.current(said ? { ...said, refused: false, undo: done ? () => void takeBack(done) : undefined } : null);
      return null;
    } catch (error) {
      draw(() => {
        settle();
        undone?.();
      });
      again();
      if (refused !== null) say.current({ title: refused, description: errorWords(error), refused: true });
      return error;
    } finally {
      if (newest.current === going) newest.current = null;
    }
  }, [again, commit, post, takeBack]);

  const undo = useCallback(() => {
    const going = newest.current;
    if (going?.taken) return true;
    // One that is still on its way is taken back once it is done, and one that is refused goes away by itself
    if (going) going.taken = true;
    const own = going?.done ?? last.current;
    if (own) void takeBack(own);
    return own !== null;
  }, [takeBack]);

  return { answer, make, undo };
}
