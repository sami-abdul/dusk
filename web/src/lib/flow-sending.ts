import { useMemo, useSyncExternalStore } from 'react';
import { REPLY_UNDO_MS, type DashboardSnapshot, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest, type FlowState } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { answerKey, answerPlace, answerStands, isFlowCard, type PlacedList } from '@dusk/shared/flow';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newTryId } from './access-api';
import { startOf } from './comms-words';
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
/** A day longer than the server shows an answer that came back. */
const KNOWN_MS = 8 * 24 * 3_600_000;
const KEPT = 'ci.flow.';
const PRESSES = `${KEPT}press.`;
/** What this browser did once for an answer that came back: put its words into the box, say so, and forget it when the person deleted it. */
const DONE = { words: `${KEPT}words-back`, told: `${KEPT}told`, deleted: `${KEPT}deleted` } as const;

/** `back`: it is on its way back, because the person pressed Undo or because nobody answered. */
interface Press {
  request: FlowAnswerRequest;
  at: string;
  step: 'new' | 'taken' | 'back';
  undo?: true;
  /** The entry it was given on. */
  on?: string;
  /** What it is about, for a notice that comes long after. */
  about?: string;
  /** When it began to go back. */
  since?: number;
}

/** Every field of what an answer belongs to. */
const fieldsOf = (key: string): string => `${key}?`;
/** The field of a question. An entry has another one for each reason, so what somebody wrote for one never goes out with an answer to the next. */
export const fieldOf = (of: Pick<FlowAnswer, 'ask' | 'entry' | 'reason'>): string => fieldsOf(answerKey(of)) + (of.ask === undefined ? encodeURIComponent(of.reason ?? '') : '');
/** What a field is for, read out of its own name. */
export function placeOfField(field: string): Pick<FlowAnswer, 'ask' | 'entry' | 'reason'> {
  const id = field.slice(field.indexOf(':') + 1, field.lastIndexOf('?'));
  if (field.startsWith('ask:')) return { ask: id };
  const reason = decodeURIComponent(field.slice(field.lastIndexOf('?') + 1));
  return { entry: id, ...(reason && { reason }) };
}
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
/** The fields with words in this browser that `which` names. Whoever reads them is drawn again when one of those changes, and not with every letter anywhere. */
function useNotes(which: (field: string, entry: string | undefined) => boolean): { field: string; note: string }[] {
  const read = () => JSON.stringify([...sharedUnder(flowDraftKey(''))].flatMap(([field, raw]) => (draftNote(raw).trim() && which(field, entryOf(raw)) ? [{ field, note: draftNote(raw) }] : [])));
  const raw = useSyncExternalStore(subscribeCardDrafts, read, read);
  return useMemo(() => JSON.parse(raw) as { field: string; note: string }[], [raw]);
}
/** All that is typed for this entry, whatever was asked there at the time, also by an agent. */
export const useNotesOn = (entry: string) => useNotes((field, on) => on === entry || placeOfField(field).entry === entry);
/** The words that are left over: what they were typed for is not asked any more. */
export const useNotesLeft = (list: PlacedList, open: readonly (string | null)[]) => useNotes((field) => !open.includes(field) && !answerPlace(list, placeOfField(field)));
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

let openQuestions: (fields: readonly string[]) => void = () => undefined;
/** The app says how questions open, by their fields. */
export function openQuestionsWith(open: (fields: readonly string[]) => void): void {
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
/** The boxes in this window about answers that came back, and whether each is in sight. Null until the browser has said so. */
const boxes = new Map<string, boolean | null>();
const isInBox = (id: string): boolean => boxes.get(id) ?? boxes.has(id);
/** What the last notice about several answers is about. One about a single answer beside it changes nothing here. */
let several: readonly FlowAnswer[] = [];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const noteOf = (id: string) => ({ id: `flow:${id}`, description: undefined, action: undefined, duration: LONG_MS });
const openAction = (...fields: string[]) => ({ label: 'Open', onAction: () => openQuestions(fields) });
/** What Flow itself answers with. Nothing of the press is on its way then, whatever became of the tries before. */
const REFUSED = [400, 404, 409];
/** What anything before Flow answers with, such as a sign-in that is over. That says nothing of an earlier try. */
const isRefusal = (error: unknown): error is ApiError => error instanceof ApiError && error.status >= 400 && error.status < 500;
const isFromFlow = (error: unknown): error is ApiError => isRefusal(error) && REFUSED.includes(error.status);

/** Sends a pressed answer and typed words as one, and takes the words out of their box. `on` is the entry whose card it was. */
export function sendAnswer(answer: Omit<FlowAnswerRequest, 'id'>, on?: string, about?: string): void {
  const id = newTryId();
  asOne(() => {
    keepPress(id, { request: { ...answer, id }, at: new Date().toISOString(), step: 'new', on, ...(about && { about: startOf(about, 90) }) });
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
// A snapshot can supply the words for Undo only. Delivery retries always use the original stored request, including asRead.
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
        // The page may have been closed in between, for a day
        const note = { ...noteOf(id), description: press.about && `“${press.about}”` };
        if (undo) toast.warning(fate === 'sent' ? 'It went out already' : 'It goes out already', note);
        else toast.success('Sent', note);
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
  const field = fieldOf(request);
  gone.add(id);
  asOne(() => {
    keepPress(id, null);
    putBack(field, request.words, on);
  });
  if (why !== null) toast.error('Nothing was sent', { ...noteOf(id), description: why, action: openAction(field) });
  else if (waits) {
    toast.dismiss(noteOf(id).id);
    openQuestions([field]);
  } else toast.success('Taken back', { ...noteOf(id), description: 'Nothing was sent.', action: openAction(field) });
}

/** What is said of answers that came back, however many they are. */
export function saysOf(back: readonly FlowAnswer[]): { says: string; more?: string } {
  const unsure = back.filter((one) => one.unsure).length;
  const sure = back.length - unsure;
  if (back.length === 1) return { says: unsure ? 'Not sure it arrived' : 'Your answer did not get through' };
  if (sure === 0) return { says: `Not sure that ${unsure} answers arrived` };
  return { says: `${sure} of your answers did not get through`, ...(unsure > 0 && { more: `Nobody knows whether ${unsure} more arrived.` }) };
}
/** What did not get through, in one notice. */
function tell(back: readonly FlowAnswer[]): void {
  const [first] = back;
  const { says, more } = saysOf(back);
  if (back.length > 1) several = back;
  const note = { ...noteOf(back.length === 1 ? first.id : 'back'), description: back.length === 1 ? first.why : more ?? 'Open them to see what you answered.', action: openAction(...back.map(fieldOf)) };
  if (back.every((one) => one.unsure)) toast.warning(says, note);
  else toast.error(says, note);
}

/** The box about this answer says all that its notice does, and a narrow window has the notice right on top of it. */
function hush(id: string): void {
  toast.dismiss(noteOf(id).id);
  const all = noteOf('back').id;
  if (!several.some((one) => one.id === id) || !toast.toasts().some((one) => one.id === all)) return;
  several = several.filter((one) => !isInBox(one.id));
  if (several.length < 2) toast.dismiss(all);
  if (several.length > 0) tell(several);
}
/** While the box about an answer that came back is in sight, this window has no notice about it. Returns how to stop. */
export function watchBox(id: string, box: Element): () => void {
  const sees = (now: boolean | null) => {
    // Somebody had it before them, so no notice comes after it
    if (boxes.get(id) && !document.hidden) once('told', id);
    if (now === null) boxes.delete(id);
    else boxes.set(id, now);
    if (now) hush(id);
    else if (now === false) look();
  };
  boxes.set(id, null);
  const observer = new IntersectionObserver((entries) => sees(entries[entries.length - 1].isIntersecting));
  observer.observe(box);
  return () => {
    observer.disconnect();
    sees(null);
  };
}

/** When this browser did it, by the ID of the answer. */
function doneNow(what: keyof typeof DONE): Record<string, number> {
  try {
    return JSON.parse(readShared(DONE[what]) ?? '{}') as Record<string, number>;
  } catch {
    // Done once more
    return {};
  }
}
/** Whether this browser does it for the first time. It knows an answer for longer than the server shows it. */
function once(what: keyof typeof DONE, id: string): boolean {
  const done = doneNow(what);
  if (Object.hasOwn(done, id)) return false;
  const known = Object.entries(done).filter(([, at]) => Date.now() - at < KNOWN_MS);
  share(DONE[what], JSON.stringify(Object.fromEntries([...known, [id, Date.now()]])));
  return true;
}

/** Deletes the words of a field, and an answer that came back, for this browser. */
export function forget(field: string, answer?: FlowAnswer): void {
  asOne(() => {
    writeNote(field, '');
    if (answer) once('deleted', answer.id);
  });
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
    // A window that nobody looks at leaves the notice to the others, and so does one that has the box
    if (!document.hidden && !isInBox(answer.id) && once('told', answer.id)) news.push(answer);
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
  const deleted = doneNow('deleted');
  const now = new Map(of.filter(({ id }) => !gone.has(id) && !Object.hasOwn(deleted, id)).map((one) => [answerKey(one), one]));
  const shown = new Set(of.map(({ id }) => id));
  for (const { request, at } of pressesNow()) if (!shown.has(request.id)) now.set(answerKey(request), { ...request, at, state: 'waiting' });
  return now;
}

/**
 * The cards of Needs you with what was pressed here a moment ago. The server closes and opens them too, and until it has said so
 * a question that somebody answered would stand there on, and one that they took back would be gone.
 */
export function withAnswers(snapshot: DashboardSnapshot, { answers: of }: FlowState): DashboardSnapshot {
  if (!snapshot.cards.some(isFlowCard)) return snapshot;
  const now = answersNow(of);
  const takenBack = new Set(of.filter(({ id }) => gone.has(id)).map(answerKey));
  let isSame = true;
  const cards = snapshot.cards.map((card) => {
    if (!isFlowCard(card)) return card;
    const key = answerKey({ ask: card.metadata.flowAsk });
    const answer = now.get(key);
    const isOpen = card.status === 'open' || card.status === 'snoozed';
    if (isOpen ? !answer || !answerStands(answer, Date.now()) : answer || !takenBack.has(key)) return card;
    isSame = false;
    return isOpen ? { ...card, status: 'done' as const, resolvedAt: answer!.at, resolutionNote: [answer!.answer, answer!.words].filter(Boolean).join('\n') }
      // One that was put off waits on until its day
      : { ...card, status: Date.parse(card.snoozedUntil ?? '') > Date.now() ? 'snoozed' as const : 'open' as const, resolvedAt: null, resolutionNote: null };
  });
  return isSame ? snapshot : { ...snapshot, cards };
}

let version = 0;
export const answersVersion = (): number => version;
export const subscribeAnswers = (reader: () => void) => subscribeShared(KEPT, () => { version += 1; reader(); });
export function useFlowAnswers({ answers: of }: FlowState): Map<string, FlowAnswer> {
  const at = useSyncExternalStore(subscribeAnswers, answersVersion, answersVersion);
  return useMemo(() => answersNow(of), [of, at]);
}
