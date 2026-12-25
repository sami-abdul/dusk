import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { errorWords } from '@/lib/comms-words';
import { changeWorkMessage, changeWorkPerson, readWorkMessages } from '@/lib/found-workstreams-api';
import { subscribeWorkstreamsFound } from '@/lib/live-events';
import type { WorkMessage, WorkMessageChange, WorkMessagesAnswer, WorkPersonChange, WorkPersonMatch } from '@/lib/types';
import { headingsOf } from '@/lib/work-messages';
import { beside, showNote } from './useWorkChanges';

/** What was read of each workstream, kept for the page's life, so that coming back to one shows it at once. */
const known = new Map<string, WorkMessagesAnswer>();
const KEEP = 100;

export function forgetWorkMessagesForTest(): void {
  known.clear();
}

function keep(id: string, answer: WorkMessagesAnswer): void {
  known.delete(id);
  known.set(id, answer);
  for (const old of [...known.keys()].slice(0, Math.max(0, known.size - KEEP))) known.delete(old);
}

/** What the person says of a message. Yes, it is about this, or no. */
type Say = 'confirmed' | 'not_about_it';
const NOTHING: ReadonlyMap<string, Say> = new Map();
const NO_PEOPLE: ReadonlySet<string> = new Set();

const withSaid = (answer: WorkMessagesAnswer, said: ReadonlyMap<string, Say>, peopleGone: ReadonlySet<string>): WorkMessagesAnswer =>
  (said.size === 0 && peopleGone.size === 0 ? answer : {
    ...answer,
    messages: said.size === 0 ? answer.messages : answer.messages.flatMap((one) => {
      const link = said.get(one.id);
      return !link ? one : link === 'confirmed' ? { ...one, link } : [];
    }),
    people: peopleGone.size === 0 ? answer.people : answer.people.filter((one) => !peopleGone.has(one.id)),
  });

export interface WorkSaid {
  /** Null until it was read once. */
  answer: WorkMessagesAnswer | null;
  /** Somebody said something about this work, or can be reminded of it. It stays so while the page shows it. */
  any: boolean;
  /** The last read did not work. */
  failed: boolean;
  again: () => void;
  /** Shows at once, and has a way back. `title` is what the message stands under. */
  say: (message: WorkMessage, link: Say, title: string) => void;
  /** Confirms or rejects a proposed login-to-sender match, with a way back. */
  sayPerson?: (person: WorkPersonMatch, same: boolean) => void;
}

/** What was said about a workstream, read when the page shows it and again whenever the server says that something changed. */
export function useWorkMessages(id: string | undefined): WorkSaid {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [failed, setFailed] = useState<string | null>(null);
  /** What the server has yet to answer. */
  const [saying, setSaying] = useState(NOTHING);
  const [sayingPeople, setSayingPeople] = useState(NO_PEOPLE);
  const read = useRef(() => {});
  /** Counts what the person said, as it goes out and as it is answered. */
  const changes = useRef(0);

  useEffect(() => {
    if (id === undefined) return;
    const controller = new AbortController();
    let running = false;
    /** Something changed while a read was on its way, or while nobody saw the page. */
    let owed = false;
    const run = async () => {
      if (running || document.hidden) {
        owed = true;
        return;
      }
      running = true;
      do {
        owed = false;
        const before = changes.current;
        try {
          const answer = await readWorkMessages(id, controller.signal);
          if (controller.signal.aborted) return;
          // The person said something meanwhile, so this may be from before it
          if (before !== changes.current) owed = true;
          else {
            keep(id, answer);
            setFailed(null);
            redraw();
          }
        } catch {
          if (controller.signal.aborted) return;
          setFailed(id);
        }
      } while (owed && !document.hidden);
      running = false;
    };
    const shown = () => {
      if (owed && !document.hidden) void run();
    };
    read.current = () => void run();
    void run();
    const stop = subscribeWorkstreamsFound(() => void run());
    document.addEventListener('visibilitychange', shown);
    return () => {
      read.current = () => {};
      stop();
      document.removeEventListener('visibilitychange', shown);
      controller.abort();
    };
  }, [id]);
  useEffect(() => () => { beside.undo = null; }, []);

  const again = useCallback(() => read.current(), []);
  useAgainWhenBack(failed !== null, again);

  const say = useCallback((message: WorkMessage, link: Say, title: string) => {
    const send = async (change: WorkMessageChange) => {
      changes.current += 1;
      try {
        await changeWorkMessage(message.id, change);
      } finally {
        changes.current += 1;
        read.current();
      }
    };
    let kept: Promise<boolean>;
    let isTaken = false;
    const undo = async () => {
      if (beside.undo === undo) beside.undo = null;
      isTaken = true;
      if (!(await kept)) return;
      try {
        await send({ asFound: true });
        showNote(null);
      } catch (error) {
        showNote({ title: 'This could not be taken back', description: errorWords(error), refused: true, undo });
      }
    };
    const tell = async (): Promise<boolean> => {
      Object.assign(beside, { undo, at: Date.now() });
      isTaken = false;
      setSaying((now) => new Map(now).set(message.id, link));
      try {
        await send({ link });
        known.forEach((answer, of) => known.set(of, withSaid(answer, new Map([[message.id, link]]), NO_PEOPLE)));
        if (link === 'not_about_it' && !isTaken) showNote({ title: `Taken off “${title}”`, refused: false, undo });
        return true;
      } catch (error) {
        if (beside.undo === undo) beside.undo = null;
        const isGone = error instanceof ApiError && error.status === 404;
        showNote({ title: 'This could not be kept', description: errorWords(error), refused: true, undo: isGone ? undefined : () => (kept = tell()) });
        return false;
      } finally {
        setSaying((now) => new Map([...now].filter(([one]) => one !== message.id)));
      }
    };
    kept = tell();
  }, []);

  const sayPerson = useCallback((person: WorkPersonMatch, same: boolean) => {
    const send = async (change: WorkPersonChange) => {
      changes.current += 1;
      try {
        await changeWorkPerson(person.id, change);
      } finally {
        changes.current += 1;
        read.current();
      }
    };
    let kept: Promise<boolean>;
    let isTaken = false;
    const undo = async () => {
      if (beside.undo === undo) beside.undo = null;
      isTaken = true;
      if (!(await kept)) return;
      try {
        await send({ asFound: true });
        showNote(null);
      } catch (error) {
        showNote({ title: 'This could not be taken back', description: errorWords(error), refused: true, undo });
      }
    };
    const tell = async (): Promise<boolean> => {
      Object.assign(beside, { undo, at: Date.now() });
      isTaken = false;
      setSayingPeople((now) => new Set(now).add(person.id));
      try {
        await send({ same });
        known.forEach((answer, of) => known.set(of, withSaid(answer, NOTHING, new Set([person.id]))));
        if (!isTaken) showNote({ title: same ? `Matched ${person.login} to ${person.sender}` : `Not ${person.sender}`, refused: false, undo });
        return true;
      } catch (error) {
        if (beside.undo === undo) beside.undo = null;
        const isGone = error instanceof ApiError && error.status === 404;
        showNote({ title: 'This could not be kept', description: errorWords(error), refused: true, undo: isGone ? undefined : () => (kept = tell()) });
        return false;
      } finally {
        setSayingPeople((now) => new Set([...now].filter((one) => one !== person.id)));
      }
    };
    kept = tell();
  }, []);

  const last = id === undefined ? undefined : known.get(id);
  const answer = last ? withSaid(last, saying, sayingPeople) : null;
  const had = useRef<string>(undefined);
  if (answer && (headingsOf(answer).length > 0 || answer.people.length > 0)) had.current = id;
  return { answer, any: id !== undefined && had.current === id, failed: failed !== null && failed === id, again, say, sayPerson };
}
