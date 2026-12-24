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
  /** Takes the change back, or tries that again. Resolves with the error when that was refused. Missing when it cannot be. */
  undo?: () => Promise<unknown>;
  /** The note has left the page without a press on its button. */
  onGone?: () => void;
}

export function showNote(note: WorkNote | null): void {
  if (!note) return void toast.dismiss(NOTE);
  const { title, description, refused, undo, onGone } = note;
  const action = undo && { label: refused ? 'Try again' : 'Undo', onAction: () => void undo() };
  // An update keeps what it does not name, so this is always named
  const onDismiss = ({ reason }: { reason: string }) => {
    if (reason !== 'action') onGone?.();
  };
  if (refused) toast.error(title, { id: NOTE, description, action, onDismiss });
  else toast.success(title, { id: NOTE, duration: NOTE_MS, description, action, onDismiss });
}

/** What the person changed on the page after the list, such as what they said of a message. The next ⌘Z takes that back first. */
export const beside: { undo: (() => unknown) | null; at: number } = { undo: null, at: 0 };

/** A change that can still be taken back. */
interface Done extends Pick<WorkChange, 'undoing' | 'undone' | 'instead' | 'over'> {
  at: number;
  token: string;
}
const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;
/** The server takes back only the newest change of all windows. */
const taking = ({ token, instead }: Done) => () => undoWorkstreams(token).catch((error: unknown) => {
  if (instead && isGone(error)) return instead();
  throw error;
});

/** The newest change, while the server has yet to answer it. */
interface Going extends Pick<WorkChange, 'undoing'> {
  at: number;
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
  /** Takes the last change back. False when there is none, or when it is older than `since`. */
  undo: (since?: number) => boolean;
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
  /** The note on screen is of a change that can be taken back after a newer one too. */
  const lasting = useRef(false);
  /** What the change of the note on screen does once the way back is gone. */
  const over = useRef<WorkChange['over']>(undefined);
  const tell = useCallback((note: WorkNote | null, { instead, over: next }: Pick<WorkChange, 'instead' | 'over'> = {}) => {
    const end = () => {
      if (over.current !== next) return;
      over.current = undefined;
      next?.();
    };
    // A newer note takes the place of the last one, and so its way back
    over.current?.();
    over.current = next;
    lasting.current = instead !== undefined;
    say.current(note && next ? { ...note, onGone: end } : note);
  }, []);
  const answer = useMemo(() => pending.reduce((list, { edit }) => edit(list), known), [known, pending]);

  const takeBack = useCallback(async (own: Done | Promise<Done | null>): Promise<unknown> => {
    last.current = null;
    if ('token' in own) {
      own.undoing?.();
      if (over.current === own.over) over.current = undefined;
    }
    let done: Done | null = null;
    // In line at once, so that a change that follows waits for it
    const turn = line.current.then(async () => {
      done = await own;
      if (done) await post(taking(done), done.undone);
      return done !== null;
    });
    line.current = turn.catch(() => {});
    try {
      if (await turn) tell(null);
      return null;
    } catch (error) {
      // It may still work once the server answers again, unless another change came in between
      const later = !isGone(error) && last.current === null ? done : null;
      last.current ??= later;
      tell({ title: 'This could not be taken back', description: errorWords(error), refused: true, undo: later ? () => takeBack(later) : undefined }, { over: (done as Done | null)?.over });
      again();
      return error;
    }
  }, [again, post, tell]);

  const make = useCallback(async ({ send, edit, also, said, refused, arrived, undoing, undone, instead, over: ends }: WorkChange) => {
    const key = ++serial.current;
    beside.undo = null;
    const at = Date.now();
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
    const going: Going = { at, done: turn.then(({ undo }) => (undo ? { at, token: undo, undoing, undone, instead, over: ends } : null), () => null), taken: false, undoing };
    line.current = going.done;
    newest.current = going;
    try {
      await turn;
      const done = await going.done;
      // Its way back is in line already, and says how that went
      if (going.taken) return null;
      last.current = done;
      if (said) tell({ ...said, refused: false, undo: done ? () => takeBack(done) : undefined }, { instead, over: ends });
      // Without a note of its own the one before it leaves too, because that press would take back this one
      else if (!lasting.current) tell(null);
      return null;
    } catch (error) {
      draw(() => {
        settle();
        undone?.();
      });
      again();
      if (refused !== null) tell({ title: refused, description: errorWords(error), refused: true });
      return error;
    } finally {
      if (newest.current === going) newest.current = null;
    }
  }, [again, commit, post, takeBack, tell]);

  const undo = useCallback((since = 0) => {
    if (beside.undo && beside.at >= since) {
      beside.undo();
      return true;
    }
    const going = newest.current;
    const at = going?.at ?? last.current?.at ?? 0;
    if (at < since) return false;
    going?.undoing?.();
    if (going?.taken) return true;
    // One that is still on its way is taken back once it is done, and one that is refused goes away by itself
    if (going) going.taken = true;
    const own = going?.done ?? last.current;
    if (own) void takeBack(own);
    return own !== null;
  }, [takeBack]);

  return { answer, make, undo };
}
