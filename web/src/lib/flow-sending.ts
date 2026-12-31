import { useMemo, useSyncExternalStore } from 'react';
import { REPLY_UNDO_MS, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest, type FlowState } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { answerKey } from '@dusk/shared/flow';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newTryId } from './access-api';
import { ApiError } from './api';
import { draftStorageKey, readCardDraft, writeCardDraft } from './draft-store';
import { asOne, readShared, share, sharedUnder, subscribeShared } from './every-window';
import { FLOW_CARDS } from './finished-card';
import { flowApi } from './flow-api';

/**
 * Answers from Flow. The server keeps each for a moment and sends it once, also when this page is closed by then. Here is
 * the press, its Undo, and what the person hears of it, whatever they look at.
 *
 * A press takes the words out of the box, and the browser keeps them until the server shows that it has them. The same press
 * can go out twice and counts once, and one that was taken back never goes out. So a press without an answer is tried again
 * for a moment and then taken back, and its words are in the box again.
 */

/** One request may take so long. */
const TRY_MS = 5_000;
const AGAIN_MS = 1_000;
const SELDOM_MS = 15_000;
/** After this without an answer a press is taken back, and nothing hurries any more. */
const GIVE_UP_MS = 15_000;
/** A press this old that no window works on is left over from one that closed. */
const LEFT_MS = 20_000;
const LONG_MS = 12_000;
const PRESSES = 'ci.flow.press.';
/** What this browser did once for an answer that came back: put its words into the box, and say so. */
const DONE = { words: 'ci.flow.words-back', told: 'ci.flow.told' } as const;

/** `back`: it is on its way back, because the person pressed Undo or because nobody answered. */
interface Press { request: FlowAnswerRequest; at: string; step: 'new' | 'taken' | 'back'; undo?: true }

/** The box of a question is the one of a card with this ID. */
export const flowCardId = (key: string): string => FLOW_CARDS + key;
export const flowDraftKey = (key: string): string => draftStorageKey(flowCardId(key));
export function draftNote(raw: string | null): string {
  try {
    return raw ? String((JSON.parse(raw) as { note?: string }).note ?? '') : '';
  } catch {
    return '';
  }
}
export const writeNote = (key: string, note: string): void =>
  writeCardDraft(flowDraftKey(key), note ? JSON.stringify({ askMessageId: null, rows: {}, note, reopened: [] }) : null);
/** Puts words back into their box, before what was typed there since. */
function putBack(key: string, words: string | undefined): void {
  if (!words?.trim()) return;
  const others = draftNote(readCardDraft(flowDraftKey(key)));
  if (others.trim() !== words.trim()) writeNote(key, others.trim() ? `${words.trim()}\n\n${others}` : words);
}

const readPress = (id: string): Press | null => {
  try {
    return JSON.parse(readShared(PRESSES + id) ?? 'null') as Press | null;
  } catch {
    return null;
  }
};
const keepPress = (id: string, press: Press | null) => share(PRESSES + id, press && JSON.stringify(press));
const pressesNow = () => [...sharedUnder(PRESSES).keys()].flatMap((id) => readPress(id) ?? []);

let openQuestion: (key: string) => void = () => undefined;
/** The app says how a question opens. */
export function openQuestionsWith(open: (key: string) => void): void {
  openQuestion = open;
}

/** The newest state of the server. */
let answers: readonly FlowAnswer[] = [];
/** The presses that this window works on. */
const busy = new Set<string>();
/** Taken back here, while the state may still show them. */
const gone = new Set<string>();
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const noteOf = (id: string) => ({ id: `flow:${id}`, description: undefined, action: undefined, duration: LONG_MS });
const openAction = (key: string) => ({ label: 'Open', onAction: () => openQuestion(key) });
const saysOf = (error: unknown, status: number): error is ApiError => error instanceof ApiError && error.status === status;
/** Just after a start the server has no list yet. It still has the answers from before. */
const hasNoList = (error: unknown) => saysOf(error, 404);
/** Whether the server refused it. Anything else leaves open what became of it. */
const isRefusal = (error: unknown): error is ApiError => error instanceof ApiError && error.status < 500 && error.status >= 400 && !hasNoList(error);

/** Sends a pressed answer and typed words as one, and takes the words out of their box. */
export function sendAnswer(answer: Omit<FlowAnswerRequest, 'id'>): void {
  const id = newTryId();
  asOne(() => {
    keepPress(id, { request: { ...answer, id }, at: new Date().toISOString(), step: 'new' });
    writeNote(answerKey(answer), '');
  });
  toast.success('Sent', { ...noteOf(id), duration: REPLY_UNDO_MS, action: { label: 'Undo', onAction: () => void takeBack(id) } });
  void deliver(id);
}

async function deliver(id: string): Promise<void> {
  const until = Date.now() + GIVE_UP_MS;
  /** Why the server certainly does not have it. Null once a try got no answer, which may have arrived all the same. */
  let without: string | null = '';
  busy.add(id);
  try {
    for (;;) {
      const press = readPress(id);
      if (press?.step !== 'new') return;
      try {
        await flowApi.answer(press.request, TRY_MS);
        const now = readPress(id);
        if (now?.step === 'new') keepPress(id, { ...now, step: 'taken' });
        return;
      } catch (error) {
        if (readPress(id)?.step !== 'new') return;
        if (isRefusal(error)) return void giveBack(id, press, error.message);
        without = without === null || !hasNoList(error) ? null : (error as ApiError).message;
      }
      if (Date.now() >= until) break;
      await wait(AGAIN_MS);
    }
  } finally {
    busy.delete(id);
  }
  const press = readPress(id);
  if (press?.step !== 'new') return;
  if (without) return giveBack(id, press, without);
  toast.warning(`No answer from ${BRAND.name} yet`, { ...noteOf(id), description: 'Your answer goes out once or not at all. You will hear which.' });
  await bringBack(id, press);
}

/** Undo, from the notice or from the card. */
export async function takeBack(id: string): Promise<void> {
  const known = answers.find((one) => one.id === id);
  const press: Press | null = readPress(id) ?? (known ? { request: requestOf(known), at: known.at, step: 'taken' } : null);
  if (!press || press.step === 'back') return;
  await bringBack(id, press, true);
}
const requestOf = ({ id, ask, entry, answer, words }: FlowAnswer): FlowAnswerRequest =>
  ({ id, ...(ask === undefined ? { entry } : { ask }), ...(answer !== undefined && { answer }), ...(words !== undefined && { words }) });

/** Has the server take a press back, and asks until it answers. */
async function bringBack(id: string, press: Press, undo = press.undo): Promise<void> {
  const back: Press = { ...press, step: 'back', ...(undo && { undo }) };
  keepPress(id, back);
  busy.add(id);
  const since = Date.now();
  try {
    for (;;) {
      let fate: FlowAnswerFate | null = null;
      try {
        ({ fate } = await flowApi.undo(id, TRY_MS));
      } catch (error) {
        // Signed out, the page asks again once somebody is in
        if (saysOf(error, 401)) return;
        if (isRefusal(error)) fate = 'undone';
      }
      // Another window settled it meanwhile
      if (!readPress(id)) return;
      if (fate === 'undone') return giveBack(id, back, undo ? null : 'No answer came in time.');
      if (fate) {
        keepPress(id, null);
        if (undo && fate !== 'back') toast.warning(fate === 'sent' ? 'It went out already' : 'It goes out already', noteOf(id));
        else if (fate !== 'back') toast.success('Sent', { ...noteOf(id), duration: REPLY_UNDO_MS });
        return;
      }
      const isLate = Date.now() - since > GIVE_UP_MS;
      if (undo) toast.warning(`No answer from ${BRAND.name} yet`, { ...noteOf(id), description: 'It takes the answer back as soon as it answers, unless that is out by then.' });
      await wait(isLate ? SELDOM_MS : AGAIN_MS);
    }
  } finally {
    busy.delete(id);
  }
}

/** Nothing went out. The words are in their box again. `why` is null after an Undo, which leads back to the question. */
function giveBack(id: string, { request }: Press, why: string | null): void {
  const key = answerKey(request);
  gone.add(id);
  asOne(() => {
    keepPress(id, null);
    putBack(key, request.words);
  });
  if (why === null) {
    toast.dismiss(noteOf(id).id);
    openQuestion(key);
  } else toast.error('Nothing was sent', { ...noteOf(id), description: why, action: openAction(key) });
}

/** Whether this browser does it for the first time. */
function once(what: keyof typeof DONE, id: string): boolean {
  let done: string[] = [];
  try {
    done = JSON.parse(readShared(DONE[what]) ?? '[]') as string[];
  } catch {
    // Done once more
  }
  if (done.includes(id)) return false;
  share(DONE[what], JSON.stringify([...done, id].slice(-50)));
  return true;
}

function look(): void {
  for (const answer of answers) {
    const press = readPress(answer.id);
    // The server has it and shows it to every window. What is on its way back stays until its fate is known
    if (press && press.step !== 'back' && !busy.has(answer.id)) keepPress(answer.id, null);
    if (answer.state !== 'back' || gone.has(answer.id)) continue;
    const key = answerKey(answer);
    if (once('words', answer.id)) putBack(key, answer.words);
    // A window that nobody looks at leaves the notice to the others
    if (!document.hidden && once('told', answer.id)) toast.error('Your answer did not get through', { ...noteOf(answer.id), description: answer.why, action: openAction(key) });
  }
  for (const press of pressesNow()) {
    const { id } = press.request;
    if (busy.has(id) || Date.now() - Date.parse(press.at) < LEFT_MS) continue;
    // The server took it, and the question is over by now
    if (press.step === 'taken') keepPress(id, null);
    else void bringBack(id, press);
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
/** Hears what the server says of the answers, whatever page shows. Returns how to stop it. */
export function followAnswers(state: FlowState): () => void {
  answers = state.answers;
  look();
  clearInterval(timer);
  timer = setInterval(look, LEFT_MS / 2);
  document.addEventListener('visibilitychange', look);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', look);
  };
}

/** The newest answer to each question, by its key: those the server has, and the presses it does not show yet. */
export function answersNow(of: readonly FlowAnswer[]): Map<string, FlowAnswer> {
  const now = new Map(of.filter(({ id }) => !gone.has(id)).map((one) => [answerKey(one), one]));
  const shown = new Set(of.map(({ id }) => id));
  for (const { request: { reason: _, ...request }, at } of pressesNow()) if (!shown.has(request.id)) now.set(answerKey(request), { ...request, at, state: 'waiting' });
  return now;
}

let version = 0;
const subscribe = (reader: () => void) => subscribeShared(PRESSES, () => { version += 1; reader(); });
export function useFlowAnswers({ answers: of }: FlowState): Map<string, FlowAnswer> {
  const at = useSyncExternalStore(subscribe, () => version, () => version);
  return useMemo(() => answersNow(of), [of, at]);
}
