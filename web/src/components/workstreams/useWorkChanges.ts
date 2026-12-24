import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { errorWords } from '@/lib/comms-words';
import { undoWorkstreams } from '@/lib/found-workstreams-api';
import type { WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';
import type { WorkEdit } from '@/lib/workstreams-changes';
import type { Commit, FoundWork } from './useFoundWork';

/** One note at a time: the next change takes the place of the last, and so does its way back. */
const NOTE = 'workstreams';
const NOTE_MS = 9_000;

export interface WorkChange {
  send: () => Promise<WorkstreamsChanged>;
  /** What the list looks like meanwhile. Left out where only the server knows. */
  edit?: WorkEdit;
  /** The note once it is done. */
  said?: { title: string; description?: string };
  /** The title of the note when it was refused. */
  refused: string;
  /** Drawn together with the server's list. */
  then?: (changed: WorkstreamsChanged) => void;
  /** Runs once somebody took it back. */
  undone?: () => void;
}

export interface WorkChanges {
  /** The list with every change in it that the server has yet to answer. */
  answer: WorkstreamsAnswer;
  /** Resolves with the error when the server refused it. */
  make: (change: WorkChange) => Promise<unknown>;
  /** Takes the last change back. False when there is none. */
  undo: () => boolean;
}

/** What a person changes. It shows at once, goes away again when the server refuses it, and one press takes it back. */
export function useWorkChanges(work: Pick<FoundWork, 'change' | 'again'> & { answer: WorkstreamsAnswer }, commit: RefObject<Commit | null>): WorkChanges {
  const { answer: known, change: post, again } = work;
  const [pending, setPending] = useState<readonly { key: number; edit: WorkEdit }[]>([]);
  const serial = useRef(0);
  /** They go one after the other, because each answer is the whole list. */
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const last = useRef<{ token: string; undone?: () => void } | null>(null);
  const answer = useMemo(() => pending.reduce((list, { edit }) => edit(list), known), [known, pending]);

  const takeBack = useCallback(async (): Promise<void> => {
    const change = last.current;
    if (!change) return;
    last.current = null;
    try {
      await post(() => undoWorkstreams(change.token), change.undone);
      toast.dismiss(NOTE);
    } catch (error) {
      toast.error('This could not be taken back', { id: NOTE, description: errorWords(error), action: undefined });
      again();
    }
  }, [again, post]);

  const make = useCallback(async ({ send, edit, said, refused, then, undone }: WorkChange) => {
    const key = ++serial.current;
    const draw = (change: () => void) => (commit.current ? commit.current(change) : change());
    const settle = () => setPending((now) => now.filter((one) => one.key !== key));
    if (edit) draw(() => setPending((now) => [...now, { key, edit }]));
    const turn = line.current.then(() => post(send, (changed) => {
      settle();
      then?.(changed);
    }));
    line.current = turn.catch(() => {});
    try {
      const { undo } = await turn;
      last.current = undo ? { token: undo, undone } : null;
      if (said) toast.success(said.title, { id: NOTE, duration: NOTE_MS, description: said.description, action: undo ? { label: 'Undo', onAction: takeBack } : undefined });
      // The note of the change before would take back this one
      else toast.dismiss(NOTE);
      return null;
    } catch (error) {
      draw(settle);
      again();
      toast.error(refused, { id: NOTE, description: errorWords(error), action: undefined });
      return error;
    }
  }, [again, commit, post, takeBack]);

  const undo = useCallback(() => {
    if (!last.current) return false;
    void takeBack();
    return true;
  }, [takeBack]);

  return { answer, make, undo };
}
