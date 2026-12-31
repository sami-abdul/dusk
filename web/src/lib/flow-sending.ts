import { useMemo, useSyncExternalStore } from 'react';
import { REPLY_UNDO_MS, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest, type FlowState } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { answerKey } from '@dusk/shared/flow';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newTryId } from './access-api';
import { ApiError } from './api';
import { draftStorageKey, readCardDraft, subscribeCardDrafts, writeCardDraft } from './draft-store';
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
/** An Undo that takes longer than this leads nobody away from what they do by then. */
const QUICK_MS = 2_000;
/** Another window can have a state of the server that is a moment older. */
const A_WHILE_MS = 3_600_000;
const PRESSES = 'ci.flow.press.';
/** What this browser did once for an answer that came back: put its words into the box, and say so. */
const DONE = { words: 'ci.flow.words-back', told: 'ci.flow.told' } as const;

/** `back`: it is on its way back, because the person pressed Undo or because nobody answered. */
interface Press {
  request: FlowAnswerRequest;
  at: string;
  step: 'new' | 'taken' | 'back';
  undo?: true;
  /** The entry it was given on. */
  on?: string;
  /** When it began to go back. */
  since?: number;
}

/** Every field of what an answer belongs to. */
const fieldsOf = (key: string): string => `${key}?`;
/** The field of a question. An entry has another one for each reason, so what somebody wrote for one never goes out with an answer to the next. */
export const fieldOf = (of: Pick<FlowAnswer, 'ask' | 'entry' | 'reason'>): string => fieldsOf(answerKey(of)) + (of.ask === undefined ? encodeURIComponent(of.reason ?? '') : '');
/** The box of a question is the one of a card with this ID. */
export const flowCardId = (field: string): string => FLOW_CARDS + field;
export const flowDraftKey = (field: string): string => draftStorageKey(flowCardId(field));
export function draftNote(raw: string | null): string {
  try {
    return raw ? String((JSON.parse(raw) as { note?: string }).note ?? '') : '';
  } catch {
    return '';
  }
}
/** `entry`: where it was typed. The question of an agent does not say so itself, and it can be gone tomorrow. */
export function writeNote(field: string, note: string, entry = entryOf(readCardDraft(flowDraftKey(field)))): void {
  writeCardDraft(flowDraftKey(field), note ? JSON.stringify({ askMessageId: null, rows: {}, note, reopened: [], ...(entry !== undefined && { entry }) }) : null);
}
function entryOf(raw: string | null): string | undefined {
  try {
    return raw ? (JSON.parse(raw) as { entry?: string }).entry : undefined;
  } catch {
    return undefined;
  }
}
/** What stands in the field of a question at this moment. The last letter may not be drawn yet. */
export const noteNow = (field: string): string => draftNote(readCardDraft(flowDraftKey(field)));
/** Whether something is typed for it. A page that asks for no more is not drawn again with every letter. */
export function useIsTyped(field: string | null): boolean {
  const read = () => field !== null && noteNow(field) !== '';
  return useSyncExternalStore(subscribeCardDrafts, read, read);
}
export function useDraftNote(field: string): string {
  const read = () => readCardDraft(flowDraftKey(field));
  const raw = useSyncExternalStore(subscribeCardDrafts, read, read);
  return useMemo(() => draftNote(raw), [raw]);
}
/** All that is typed for what an answer belongs to, whatever was asked there at the time. For an entry that is also what was typed for a question of an agent there. */
export function useNotes(key: string): { field: string; note: string }[] {
  const read = () => JSON.stringify([...sharedUnder(flowDraftKey(''))].flatMap(([field, raw]) =>
    (field.startsWith(fieldsOf(key)) || key === `entry:${entryOf(raw)}`) && draftNote(raw).trim() ? [{ field, note: draftNote(raw) }] : []));
  const raw = useSyncExternalStore(subscribeCardDrafts, read, read);
  return useMemo(() => JSON.parse(raw) as { field: string; note: string }[], [raw]);
}
/** Puts words back into their box, before what was typed there since. */
function putBack(field: string, words: string | undefined, entry?: string): void {
  if (!words?.trim()) return;
  const others = noteNow(field);
  if (others.trim() !== words.trim()) writeNote(field, others.trim() ? `${words.trim()}\n\n${others}` : words, entry);
}
/** Takes what is typed for one question to the field of another, on this entry. */
export function moveNote(from: string, to: string, entry: string): void {
  if (from === to) return;
  asOne(() => {
    const words = noteNow(from);
    writeNote(from, '');
    putBack(to, words, entry);
  });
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

let openQuestions: (keys: readonly string[]) => void = () => undefined;
/** The app says how questions open, by the keys of their answers. */
export function openQuestionsWith(open: (keys: readonly string[]) => void): void {
  openQuestions = open;
}
/** How often somebody pressed anything. */
let presses = 0;
const onPress = () => { presses += 1; };
const PRESS = ['pointerdown', 'keydown'] as const;

/** The newest state of the server. */
let answers: readonly FlowAnswer[] = [];
/** The presses that this window works on. */
const busy = new Set<string>();
/** Taken back here, while the state may still show them. */
const gone = new Set<string>();
/** Those whose notice offers Undo. */
const offered = new Set<string>();
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const noteOf = (id: string) => ({ id: `flow:${id}`, description: undefined, action: undefined, duration: LONG_MS });
const openAction = (...keys: string[]) => ({ label: 'Open', onAction: () => openQuestions(keys) });
/** What Flow itself answers with. Nothing of the press is on its way then, whatever became of the tries before. */
const REFUSED = [400, 404, 409];
/** What anything before Flow answers with, such as a sign-in that is over. That says nothing of an earlier try. */
const isRefusal = (error: unknown): error is ApiError => error instanceof ApiError && error.status >= 400 && error.status < 500;
const isFromFlow = (error: unknown): error is ApiError => isRefusal(error) && REFUSED.includes(error.status);

/** Sends a pressed answer and typed words as one, and takes the words out of their box. `on` is the entry whose card it was. */
export function sendAnswer(answer: Omit<FlowAnswerRequest, 'id'>, on?: string): void {
  const id = newTryId();
  asOne(() => {
    keepPress(id, { request: { ...answer, id }, at: new Date().toISOString(), step: 'new', on });
    writeNote(fieldOf(answer), '');
  });
  offered.add(id);
  toast.success('Sent', { ...noteOf(id), duration: REPLY_UNDO_MS, action: { label: 'Undo', onAction: () => void takeBack(id) } });
  void deliver(id);
}

async function deliver(id: string): Promise<void> {
  const until = Date.now() + GIVE_UP_MS;
  /** A try got no answer, so it may have arrived all the same. */
  let isUncertain = false;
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
        if (isFromFlow(error) || (isRefusal(error) && !isUncertain)) return void giveBack(id, press, error.message);
        isUncertain = true;
      }
      if (Date.now() >= until) break;
      await wait(AGAIN_MS);
    }
  } finally {
    busy.delete(id);
  }
  const press = readPress(id);
  if (press?.step !== 'new') return;
  toast.warning(`No answer from ${BRAND.name} yet`, { ...noteOf(id), description: 'Your answer goes out once or not at all. You will hear which.' });
  await bringBack(id, press);
}

/** Undo, from the notice or from the card. */
export async function takeBack(id: string): Promise<void> {
  const known = answers.find((one) => one.id === id);
  const press: Press | null = readPress(id) ?? (known ? { request: requestOf(known), at: known.at, step: 'taken' } : null);
  if (!press || press.step === 'back') return;
  offered.delete(id);
  const [before, since] = [presses, Date.now()];
  await bringBack(id, press, true, () => presses === before && Date.now() - since < QUICK_MS);
}
const requestOf = ({ id, ask, entry, reason, answer, words }: FlowAnswer): FlowAnswerRequest =>
  ({ id, ...(ask === undefined ? { entry, ...(reason !== undefined && { reason }) } : { ask }), ...(answer !== undefined && { answer }), ...(words !== undefined && { words }) });

/** Has the server take a press back, and asks until it answers. `waits`: the person still waits for the question to open. */
async function bringBack(id: string, press: Press, undo = press.undo, waits = () => false): Promise<void> {
  const back: Press = { ...press, step: 'back', since: Date.now(), ...(undo && { undo }) };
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
        if (error instanceof ApiError && error.status === 401) return;
        // Without a list the server sends no answer
        if (isFromFlow(error)) fate = 'undone';
      }
      // Another window settled it meanwhile
      if (!readPress(id)) return;
      if (fate === 'undone') return giveBack(id, back, undo ? null : 'No answer came in time.', waits());
      // The state of the server has it with its words, and says why
      if (fate === 'back') return void keepPress(id, null);
      if (fate) {
        keepPress(id, fate === 'going' ? { ...press, step: 'taken' } : null);
        if (undo) toast.warning(fate === 'sent' ? 'It went out already' : 'It goes out already', noteOf(id));
        else toast.success('Sent', { ...noteOf(id), duration: REPLY_UNDO_MS });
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

/** Nothing went out. The words are in their box again. `why` is null after an Undo, which leads back to the question while the person `waits` for that. */
function giveBack(id: string, { request, on }: Press, why: string | null, waits = false): void {
  const key = answerKey(request);
  gone.add(id);
  asOne(() => {
    keepPress(id, null);
    putBack(fieldOf(request), request.words, on);
  });
  if (why !== null) toast.error('Nothing was sent', { ...noteOf(id), description: why, action: openAction(key) });
  else if (waits) {
    toast.dismiss(noteOf(id).id);
    openQuestions([key]);
  } else toast.success('Taken back', { ...noteOf(id), description: 'Nothing was sent.', action: openAction(key) });
}

/** What did not get through, in one notice, however many they are. */
function tell(back: readonly FlowAnswer[]): void {
  const [first] = back;
  const action = openAction(...back.map(answerKey));
  if (back.length === 1) {
    const note = { ...noteOf(first.id), description: first.why, action };
    return void (first.unsure ? toast.warning('Not sure it arrived', note) : toast.error('Your answer did not get through', note));
  }
  const unsure = back.filter((one) => one.unsure).length;
  const note = { ...noteOf('back'), description: 'Open them to see what you answered.', action };
  if (unsure === back.length) toast.warning(`Not sure that ${unsure} answers arrived`, note);
  else toast.error(`${back.length - unsure} of your answers did not get through`, { ...note, ...(unsure > 0 && { description: `Nobody knows whether ${unsure} more arrived.` }) });
}

/** Whether this browser does it for the first time. It knows an answer for as long as the server shows it. */
function once(what: keyof typeof DONE, id: string): boolean {
  let done: Record<string, number> = {};
  try {
    done = JSON.parse(readShared(DONE[what]) ?? '{}') as Record<string, number>;
  } catch {
    // Done once more
  }
  if (Object.hasOwn(done, id)) return false;
  const shown = new Set(answers.map((one) => one.id));
  const known = Object.entries(done).filter(([one, at]) => shown.has(one) || Date.now() - at < A_WHILE_MS);
  share(DONE[what], JSON.stringify(Object.fromEntries([...known, [id, Date.now()]])));
  return true;
}

function look(): void {
  const news: FlowAnswer[] = [];
  const over: string[] = [];
  for (const answer of answers) {
    const press = readPress(answer.id);
    // Until it is over the press stays here with its words. What is on its way back stays until its fate is known
    if (press?.step === 'taken' && (answer.state === 'sent' || answer.state === 'back')) keepPress(answer.id, null);
    // Undo can do nothing any more. The notice would stand on under a pointer
    if (answer.state !== 'waiting' && offered.delete(answer.id)) over.push(answer.id);
    if (answer.state !== 'back' || gone.has(answer.id)) continue;
    if (once('words', answer.id)) putBack(fieldOf(answer), answer.words, press?.on);
    // A window that nobody looks at leaves the notice to the others
    if (!document.hidden && once('told', answer.id)) news.push(answer);
  }
  // What is said of one alone takes the place of its notice
  for (const id of over) if (news.length !== 1 || news[0].id !== id) toast.dismiss(noteOf(id).id);
  if (news.length > 0) tell(news);
  const shown = new Set(answers.map(({ id }) => id));
  for (const press of pressesNow()) {
    const { id } = press.request;
    if (busy.has(id)) continue;
    if (shown.has(id)) {
      if (press.step === 'new') keepPress(id, null); // The server has it, with its words
      if (press.step !== 'back') continue;
      // An Undo that was cut off. The window that asked first gets a moment for it
      const left = (press.since ?? 0) + QUICK_MS - Date.now();
      if (left > 0) setTimeout(look, left);
      else void bringBack(id, press);
      continue;
    }
    if (Date.now() - Date.parse(press.at) < LEFT_MS) continue;
    // The server had it, and its question is over. One that does not get through is shown again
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
  for (const name of PRESS) document.addEventListener(name, onPress, true);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', look);
    for (const name of PRESS) document.removeEventListener(name, onPress, true);
  };
}

/** The newest answer to each question, by its key: those the server has, and the presses it does not show yet. */
export function answersNow(of: readonly FlowAnswer[]): Map<string, FlowAnswer> {
  const now = new Map(of.filter(({ id }) => !gone.has(id)).map((one) => [answerKey(one), one]));
  const shown = new Set(of.map(({ id }) => id));
  for (const { request, at } of pressesNow()) if (!shown.has(request.id)) now.set(answerKey(request), { ...request, at, state: 'waiting' });
  return now;
}

let version = 0;
const subscribe = (reader: () => void) => subscribeShared(PRESSES, () => { version += 1; reader(); });
export function useFlowAnswers({ answers: of }: FlowState): Map<string, FlowAnswer> {
  const at = useSyncExternalStore(subscribe, () => version, () => version);
  return useMemo(() => answersNow(of), [of, at]);
}
