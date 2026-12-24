import { useCallback, useEffect, useMemo, useReducer, useRef, type RefObject } from 'react';
import { ApiError } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { readFoundWorkstream, readWorkGroup } from '@/lib/found-workstreams-api';
import type { FoundWorkstreamDetail, WorkGroupDetail } from '@/lib/types';
import type { Commit } from './useFoundWork';

/** What stands in the panel: a workstream, or what belongs to a group and to none of its workstreams. */
export type Chosen = { kind: 'work' | 'group'; id: string };
const keyOf = ({ kind, id }: Chosen) => `${kind}:${id}`;

interface Kept {
  detail: FoundWorkstreamDetail | WorkGroupDetail;
  /** The answer it was read after. A later one may have changed it. */
  round: number;
}
/** Kept for the page's life, so that walking back to one shows what was known at once. */
const kept = new Map<string, Kept>();
/** A search keeps all that it reads on top of these. */
const KEEP = 200;
/** How many are read at the same time. */
const AT_ONCE = 4;

export function forgetWorkDetailsForTest(): void {
  kept.clear();
}

export interface WorkDetails {
  work: (id: string) => FoundWorkstreamDetail | undefined;
  group: (id: string) => WorkGroupDetail | undefined;
  /** The last read of it did not work. */
  failed: (one: Chosen) => boolean;
  /** Reads it, unless it is there and still right. */
  ask: (one: Chosen) => void;
  /** Reads all of them that are not there or no longer right, for a search. */
  askAll: (ids: readonly string[]) => void;
  /** How many of these were never read. */
  missing: (ids: readonly string[]) => number;
}

/** What each workstream holds, read when somebody comes near it. What was read before stays until the new one is there. */
export function useWorkDetails(round: number, commit: RefObject<Commit | null>): WorkDetails {
  const [drawn, redraw] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(round);
  latest.current = round;
  const line = useRef<Chosen[]>([]);
  const running = useRef(new Map<string, { controller: AbortController; round: number }>());
  const broken = useRef(new Map<string, Chosen>());
  const room = useRef(KEEP);
  /** Asked for once more while it was being read. */
  const once = useRef(new Set<string>());

  const next = useCallback(() => {
    while (running.current.size < AT_ONCE && line.current.length > 0) {
      const one = line.current.shift()!;
      const key = keyOf(one);
      const began = latest.current;
      const controller = new AbortController();
      running.current.set(key, { controller, round: began });
      const reading: Promise<Kept['detail']> = one.kind === 'work'
        ? readFoundWorkstream(one.id, controller.signal) : readWorkGroup(one.id, controller.signal);
      reading.then(
        (detail) => {
          kept.delete(key);
          kept.set(key, { detail, round: began });
          for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - room.current))) kept.delete(old);
          broken.current.delete(key);
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          // It went into another one, or away. The list says so with its next answer.
          if (error instanceof ApiError && error.status === 404) kept.delete(key);
          broken.current.set(key, one);
        }
      ).finally(() => {
        if (controller.signal.aborted) return;
        running.current.delete(key);
        if (once.current.delete(key)) line.current.unshift(one);
        if (commit.current) commit.current(redraw);
        else redraw();
        next();
      });
    }
  }, [commit]);

  const ask = useCallback((one: Chosen) => {
    const key = keyOf(one);
    const now = running.current.get(key);
    if (now) {
      if (now.round !== latest.current) once.current.add(key);
      return;
    }
    // Says that it is being read again, in place of that it could not be read, also while others are read first
    const again = broken.current.delete(key);
    if (kept.get(key)?.round === latest.current && !again) return;
    line.current = [one, ...line.current.filter((other) => keyOf(other) !== key)];
    next();
    if (again) redraw();
  }, [next]);

  const askAll = useCallback((ids: readonly string[]) => {
    room.current = KEEP + ids.length;
    const waiting = new Set(line.current.map(keyOf));
    let again = false;
    for (const id of ids) {
      const one: Chosen = { kind: 'work', id };
      const key = keyOf(one);
      if (kept.get(key)?.round === latest.current || running.current.has(key) || waiting.has(key)) continue;
      again = broken.current.delete(key) || again;
      line.current.push(one);
    }
    // Those that a search knows nothing of yet come first
    line.current.sort((a, b) => Number(kept.has(keyOf(a))) - Number(kept.has(keyOf(b))));
    next();
    if (again) redraw();
  }, [next]);

  useEffect(() => {
    const open = running.current;
    return () => {
      line.current = [];
      for (const { controller } of open.values()) controller.abort();
      open.clear();
    };
  }, []);

  // What could not be read is asked for again when the server is back
  useAgainWhenBack(broken.current.size > 0, () => {
    const lost = [...broken.current.values()];
    broken.current.clear();
    lost.forEach(ask);
    redraw();
  });

  return useMemo(() => ({
    work: (id) => kept.get(keyOf({ kind: 'work', id }))?.detail as FoundWorkstreamDetail | undefined,
    group: (id) => kept.get(keyOf({ kind: 'group', id }))?.detail as WorkGroupDetail | undefined,
    failed: (one) => broken.current.has(keyOf(one)) && !running.current.has(keyOf(one)),
    ask,
    askAll,
    missing: (ids) => ids.filter((id) => !kept.has(`work:${id}`) && !broken.current.has(`work:${id}`)).length,
    // `drawn` is what says that one of them came in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [ask, askAll, drawn]);
}
