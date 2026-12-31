import { yesOrNoIn } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { useSyncExternalStore } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newsWords } from '@/components/maintenance/maintenance-words';
import { failedWords, isAnswer } from './access-api';
import { ApiError, replyFailure } from './api';
import { registerUnsentWorkGuard } from './chunk-recovery';
import { subscribeMaintenance } from './live-events';
import { maintenanceApi, newMaintenanceId } from './maintenance-api';
import type { Outgoing } from './outgoing';
import { canReach, subscribeReach } from './reach';
import { waitAfter } from './sending';
import type { MaintenanceAbout, MaintenanceChat, MaintenanceSay } from './types';

/**
 * The chat with the maintenance agent: one state for its button, for the menus that open it and for the chat itself, so
 * that it stays as it is while the person goes from page to page.
 */

/** The person's words that the server is not known to have. How far they are is told as it is of a reply to a card. */
export interface Unsent extends Pick<MaintenanceSay, 'id' | 'text' | 'picks' | 'saw'>, Pick<Outgoing, 'at' | 'since' | 'stopped' | 'mayHaveArrived' | 'reason'> {
  about: MaintenanceAbout | null;
  /** The chat that they were written in, and they go into no other. Null until the page has read which one is open. A page from before the update kept none. */
  chat?: string | null;
  /** That chat was deleted, so they stand under the one that is open and go nowhere by themselves. */
  gone?: boolean;
}

/** Where words are written: the chat on the page, and the answer in it whose question waits. */
type Place = { chat: string | null } & Pick<Unsent, 'saw'>;

export interface ChatState {
  open: boolean;
  /** Counts up each time the person asks for the chat. It takes the focus then, and not when a reload finds it open. */
  calls: number;
  /** The list of the previous chats stands in place of the open one. */
  listing: boolean;
  /** The open one. Null until it is read. */
  chat: MaintenanceChat | null;
  /** The conversation could not be read. */
  lost: boolean;
  unsent: readonly Unsent[];
  /** What stands in the box. */
  text: string;
  /** Where the last letter of it was typed. Another device can open another chat before it is sent. */
  wrote: Place | undefined;
  /** The card, workstream, group, repository or project that "Tell the maintenance agent" was pressed on. */
  pressed: MaintenanceAbout | null;
  /** What is open on the page. */
  shown: MaintenanceAbout | null;
  /** What the words in the box are about, from the first letter on. Undefined while the box is empty. */
  held: MaintenanceAbout | null | undefined;
  /** What is open, and the person took it away from the box. */
  dropped: string | null;
  /** An answer came that nobody has seen. */
  news: boolean;
}

const KEPT = 'ci.maintenance';
/** Each message that is not through has a place of its own, so two windows never write over each other's. */
const WORDS = 'ci.maintenance.';
/** Whether it is open in this window: a page that loads itself anew after an update finds it as it was. */
const OPEN = 'ci.maintenance-open';
const NOTE = 'maintenance';
const START: ChatState = {
  open: false, calls: 0, listing: false, chat: null, lost: false, unsent: [], text: '', wrote: undefined, pressed: null, shown: null, held: undefined, dropped: null, news: false,
};

/** What a reload brings back: the words in the box, and those that are not through. */
function kept(): Partial<ChatState> {
  try {
    const { localStorage, sessionStorage } = window;
    const read = <T,>(key: string) => JSON.parse(localStorage.getItem(key) ?? '{}') as T;
    const { text = '', held, wrote } = read<Partial<ChatState>>(KEPT);
    const unsent = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
      .filter((key) => key.startsWith(WORDS))
      .map((key) => read<Unsent>(key))
      // Nobody heard what became of a try that was under way.
      .map((one) => (one.since === undefined ? one : { ...one, since: undefined, mayHaveArrived: true }))
      .map((one) => (one.chat === undefined ? fromBefore(one) : one))
      .sort((a, b) => a.at - b.at);
    return { open: sessionStorage.getItem(OPEN) !== null, text, wrote, held: text ? held ?? null : undefined, unsent };
  } catch {
    return {};
  }
}

/** Nobody knows which chat words were written in that a page from before the update left. The person says once more where they go. */
function fromBefore(words: Unsent): Unsent {
  // Those that did arrive go once the server says so.
  if (words.mayHaveArrived) asked.add(words.id);
  return words.stopped ? words : { ...words, stopped: true, mayHaveArrived: false, reason: `${BRAND.name} was updated before ${words.mayHaveArrived ? 'it was confirmed' : 'it went out'}.` };
}

function keep(key: string, value: object | null): void {
  try {
    if (value) window.localStorage.setItem(key, JSON.stringify(value));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be blocked. The words then last as long as the page.
  }
}

let state: ChatState = START;
let isRead = false;
const readers = new Set<() => void>();
const watch = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

function set(part: Partial<ChatState>): void {
  const { open, text, wrote, held, pressed, unsent } = state;
  state = { ...state, ...part };
  if (open !== state.open) {
    try {
      if (state.open) window.sessionStorage.setItem(OPEN, '');
      else window.sessionStorage.removeItem(OPEN);
    } catch {
      // Storage can be blocked. A reload then finds it closed.
    }
  }
  if (text !== state.text || wrote !== state.wrote || held !== state.held || pressed !== state.pressed) {
    keep(KEPT, state.text ? { text: state.text, wrote: state.wrote, held: aboutOf(state) } : null);
  }
  if (unsent !== state.unsent) {
    for (const { id } of unsent) if (!state.unsent.some((one) => one.id === id)) keep(WORDS + id, null);
    for (const one of state.unsent) if (!unsent.includes(one)) keep(WORDS + one.id, one);
  }
  for (const reader of [...readers]) reader();
}

function now(): ChatState {
  if (!isRead) {
    isRead = true;
    state = { ...state, ...kept() };
  }
  return state;
}

/** One part of the state. `pick` gives a part as it stands there, and makes nothing new. */
export const useMaintenanceChat = <T,>(pick: (state: ChatState) => T): T => useSyncExternalStore(watch, () => pick(now()), () => pick(START));

const nameOf = (about: Pick<MaintenanceAbout, 'kind' | 'id' | 'within'> | null | undefined) => (about ? [about.kind, about.id, about.within].join(':') : null);
export const sameAbout = (a: MaintenanceAbout | null | undefined, b: MaintenanceAbout | null | undefined): boolean => nameOf(a) === nameOf(b);

/** What the next message is about, as the box says it. */
export const aboutOf = ({ pressed, held, shown, dropped }: ChatState): MaintenanceAbout | null =>
  pressed ?? (held !== undefined ? held : nameOf(shown) === dropped ? null : shown);

/** What is open by now, when the words in the box are about something else. */
export const openedSince = (one: ChatState): MaintenanceAbout | null =>
  one.text && one.shown && !sameAbout(one.shown, aboutOf(one)) && nameOf(one.shown) !== one.dropped ? one.shown : null;

// ---- The door ----

/** Opens the chat. What the person pressed stands in the box then, and an empty box that is opened again names what is open. */
export function openChat(about?: MaintenanceAbout): void {
  const { open, calls, text, pressed } = now();
  set({ open: true, listing: false, calls: calls + 1, news: false, pressed: about ?? (open || text ? pressed : null) });
  toast.dismiss(NOTE);
  missed?.();
  missed = null;
  followChat();
}
export const closeChat = (): void => set({ open: false, listing: false });
export const toggleChat = (): void => (now().open ? closeChat() : openChat());

/** The page says what is open on it, or null. */
export function showsNow(about: MaintenanceAbout | null): void {
  const { shown } = now();
  if (sameAbout(shown, about) && shown?.name === about?.name && shown?.exact === about?.exact) return;
  set({ shown: about, ...(!sameAbout(shown, about) && { dropped: null }) });
}

// ---- The box ----

export function write(text: string): void {
  const before = now();
  const wrote = !text ? undefined : before.chat ? placeOf(before.chat) : before.wrote;
  // What the words are about is settled with the first letter. The next card may open by itself while the person writes.
  set({ text, wrote, held: !text ? undefined : before.held !== undefined ? before.held : aboutOf({ ...before, pressed: null }) });
}

/** Takes away what the box names. */
export function aboutNothing(): void {
  const before = now();
  set({ pressed: null, held: before.text ? null : undefined, dropped: nameOf(before.shown) });
}

/** The words are about what is open by now. */
export const aboutShown = (): void => set({ pressed: null, dropped: null, held: now().text ? now().shown : undefined });

// ---- The conversation ----

let following: (() => void) | null = null;
/** Reads the conversation, and again whenever it changed anywhere. Once is enough for as long as the page lives. */
export function followChat(): void {
  if (following) return;
  following = subscribeMaintenance(() => void readChat());
  void readChat();
}

/** Presses here that open another chat and are on their way. Nobody needs to be told of what they open. */
let presses = 0;

function take(chat: MaintenanceChat): void {
  const { chat: before, text, wrote } = now();
  // An older answer can come after a newer one, also after that of a new conversation
  if (before && chat.revision < before.revision) return;
  const there = new Set([...chat.messages.map(({ id }) => id), ...(chat.elsewhere ?? []).map(({ answer }) => answer.to)]);
  // A deleted chat that is open came back, and what was not sent in it can go there again.
  const isBack = (one: Unsent) => one.gone === true && one.chat === chat.id;
  const isOther = state.unsent.some((one) => there.has(one.id) || isBack(one) || one.chat === null);
  const unsent = state.unsent.filter(({ id }) => !there.has(id))
    .map((one) => (isBack(one) ? { ...one, gone: undefined, reason: undefined } : one.chat === null ? { ...one, chat: chat.id } : one));
  // What was written before the first chat could be read belongs to that one. It has seen no question.
  set({ chat, lost: false, ...(isOther && { unsent }), ...(text && !wrote?.chat && { wrote: { chat: chat.id } }) });
  const left = presses || before?.id === chat.id ? undefined : unsent.find((one) => !one.stopped && one.chat !== chat.id && (!before || one.chat === before.id));
  if (left?.chat) goesElsewhere(left.chat);
  tell(chat);
}

/** What was sent from this page and has no answer yet. */
const asked = new Set<string>();
// Words on their way would be cut off by a page that loads itself anew.
registerUnsentWorkGuard(() => state.unsent.some(({ stopped }) => !stopped));

/** Says that an answer came to somebody who closed its chat meanwhile, or opened another one. */
function tell({ id, messages, elsewhere = [] }: MaintenanceChat): void {
  const all = [...messages.map((answer) => ({ chat: id, answer })), ...elsewhere];
  for (const { chat, answer: one } of all) {
    if (one.from !== 'agent' || one.state === 'waits' || one.state === 'reading' || !asked.delete(one.to)) continue;
    if ((state.open && !state.listing && chat === id) || one.state === 'stopped') continue;
    const { title, line, press, type } = newsWords(one);
    const say = () => toast[type](title, { id: NOTE, description: line, action: { label: press, onAction: () => showChat(chat) } });
    if (!state.open) {
      set({ news: true });
      // The panel opens at the open chat, and says there once more where the answer stands.
      missed = () => { if (state.chat?.id !== chat) say(); };
    }
    say();
  }
}

/** Tells of news that came to a closed panel, for as long as nobody opened it. */
let missed: (() => void) | null = null;

const goesElsewhere = (chat: string) =>
  toast.info('Your message goes to the chat you wrote it in', { id: NOTE, description: 'Another chat was opened meanwhile.', action: { label: 'Open', onAction: () => showChat(chat) } });

/** Opens the panel at a chat, from a notice. */
function showChat(chat: string): void {
  missed = null;
  openChat();
  goTo(chat).catch((err: unknown) => toast.error('The chat was not opened', { id: NOTE, description: failedWords(err) }));
}

/** Of so many words at once it asks what became of them in another chat. */
const ASKED_AT_ONCE = 20;

let reading: Promise<void> | null = null;
/** It changed again while it was read. */
let owed = false;
/** Reads it as it is now. Many changes one after the other are one read more, not one each. */
export function readChat(): Promise<void> {
  owed = true;
  const read = async () => {
    while (owed) {
      owed = false;
      try {
        // Also of those in the chat on this page: another one can be open by now, and their answer there
        take(await maintenanceApi.read([...asked].slice(-ASKED_AT_ONCE)));
      } catch {
        set({ lost: true });
      }
    }
    reading = null;
  };
  return (reading ??= read());
}

/** Sends what stands in the box. The words stand in the chat at once, and stay there until they are through. */
export function say(text: string): void {
  const { chat, wrote } = now();
  const about = aboutOf(now());
  set({ text: '', wrote: undefined, held: undefined, pressed: null });
  // Another device can have opened another chat after the last letter, or another question can wait there. A yes is for neither.
  const place = wrote ?? here();
  sayAbout(text, about, undefined, place);
  if (chat && place.chat && place.chat !== chat.id) goesElsewhere(place.chat);
}

/** Where a letter is typed: the question that waits there goes along with it. Nothing else gives words a question. */
const placeOf = (chat: MaintenanceChat): Place => {
  const asks = chat.messages.findLast((one) => one.from === 'agent' && one.question?.open);
  return { chat: chat.id, ...(asks && { saw: asks.id }) };
};
const here = (): Place => ({ chat: now().chat?.id ?? null });

/** Sends words that a button stands for. What is being typed meanwhile stays in the box. */
export function sayAbout(text: string, about: MaintenanceAbout | null, picks?: MaintenanceSay['picks'], place: Place = { ...here(), ...(picks && { saw: picks.answer }) }): void {
  // An answer to the same question that was refused has done its part.
  if (picks) set({ unsent: now().unsent.filter((one) => !(one.stopped && one.picks?.answer === picks.answer)) });
  // A clock that was set back must not change the order.
  const at = Math.max(Date.now(), (now().unsent.at(-1)?.at ?? 0) + 1);
  add({ id: newMaintenanceId(), at, text, about, ...(picks && { picks }), ...place });
}

function add(words: Unsent): void {
  set({ unsent: [...now().unsent, words].sort((a, b) => a.at - b.at) });
  hurry();
}
/** Undo of a removal. They go on where they were. */
export const putBack = add;

const change = (id: string, part: Partial<Unsent>) => set({ unsent: now().unsent.map((one) => (one.id === id ? { ...one, ...part } : one)) });

/** Sends words once more that were refused, under the ID that they had and to the question that they were for. */
export function sayAgain(id: string): void {
  const words = now().unsent.find((one) => one.id === id);
  change(id, { stopped: false, reason: undefined, chat: words?.chat ?? here().chat });
  hurry();
}

/** The words that go out next. Those that were refused hold back nobody. */
const nextOf = () => now().unsent.find(({ stopped }) => !stopped);
/** Whether somebody is let in. Until then nothing goes out. */
let isOn = false;
let isGoing = false;
let misses = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Brings the words to the server, one after the other. Those that get no answer go out again by themselves. */
async function bringAll(): Promise<void> {
  clearTimeout(timer);
  if (!isOn || isGoing || !nextOf() || !canReach()) return;
  isGoing = true;
  followChat();
  if (!state.chat) await (reading ?? readChat());
  let next = nextOf();
  while (isOn && next?.chat && canReach() && (await bring(next, next.chat))) next = nextOf();
  isGoing = false;
  if (isOn && next && canReach()) timer = setTimeout(() => void bringAll(), waitAfter(misses++));
}

/** Nothing has to wait longer for what stood in its way until now. */
function hurry(): void {
  misses = 0;
  void bringAll();
}

/** One try. False when no answer came, so the same words are next again. The same ID never does anything twice. */
async function bring(words: Unsent, chat: string): Promise<boolean> {
  const { id, text, about, picks, saw } = words;
  const since = Date.now();
  asked.add(id);
  change(id, { since });
  try {
    const thing = about && { kind: about.kind, id: about.id, ...(about.within && { within: about.within }) };
    take(await maintenanceApi.say({ chat, id, text, about: thing, ...(picks && { picks }), ...(saw && { saw }), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    // Whoever is not let in is asked to sign in, and that says nothing of the words.
    const refused = isAnswer(err) && status !== 401;
    const gone = refused && status === 410;
    // They went with their chat, which the person deleted here meanwhile. Undo can have put them back since, and they go out anew.
    if (!now().unsent.some((one) => one.id === id && one.since === since)) return true;
    change(id, { since: undefined, ...(gone && { gone }), ...(status !== 401 && { stopped: refused, mayHaveArrived: !refused, reason: refused ? err.message : replyFailure(err).error }) });
    if (refused && !(state.open && !state.listing && isHere(now().unsent.find((one) => one.id === id) ?? words, state.chat))) {
      const say = () => toast.error('Your message was not sent', { id: NOTE, description: err.message, action: { label: 'Open', onAction: () => (gone ? openChat() : showChat(chat)) } });
      if (!state.open) {
        set({ news: true });
        // As with an answer: the panel can open at another chat, which shows nothing of them.
        missed = () => { if (state.unsent.some((one) => one.id === id && one.stopped && !isHere(one, state.chat))) say(); };
      }
      say();
    }
    return refused;
  }
  // The server has them, also when another chat is open by now
  dropUnsent(id);
  return true;
}

/** Sends as long as the page is let in, also with the chat closed. Returns how to stop. */
export function startSaying(): () => void {
  isOn = true;
  // Another window brought them through, or took them back.
  const gone = ({ key, newValue }: StorageEvent) => { if (key?.startsWith(WORDS) && newValue === null) dropUnsent(key.slice(WORDS.length)); };
  window.addEventListener('storage', gone);
  const leave = subscribeReach(hurry);
  hurry();
  return () => {
    isOn = false;
    clearTimeout(timer);
    leave();
    window.removeEventListener('storage', gone);
  };
}

/** Whether words that are not through stand under the open chat. Those of a deleted one have no other place. */
export const isHere = ({ chat, gone }: Unsent, open: Pick<MaintenanceChat, 'id'> | null): boolean => gone === true || !chat || chat === open?.id;

/** Takes words out of the chat that are not through. */
export const dropUnsent = (id: string): void => set({ unsent: now().unsent.filter((one) => one.id !== id) });

/** Puts them back into the box, in front of what stands there. */
export function editUnsent(id: string): void {
  const before = now();
  const words = before.unsent.find((one) => one.id === id);
  if (!words) return;
  const { chat } = words.gone || !words.chat ? here() : { chat: words.chat };
  set({
    unsent: before.unsent.filter((one) => one.id !== id),
    text: [words.text, before.text].filter(Boolean).join('\n'),
    wrote: { chat, ...(chat === words.chat && words.saw && { saw: words.saw }) },
    held: words.about,
    pressed: null,
  });
}

/** What a request about the conversation answers replaces it. A refused one throws. */
const taken = async (request: Promise<MaintenanceChat>): Promise<MaintenanceChat> => {
  const chat = await request;
  take(chat);
  return chat;
};
export const undoChanges = async (answer: string, changes: string[]): Promise<void> => void (await taken(maintenanceApi.undo(answer, changes)));
export const stopAnswer = async (answer: string): Promise<void> => void (await taken(maintenanceApi.stop(answer)));

// ---- The other chats ----

export const listChats = (): void => set({ listing: true });
export const leaveList = (): void => set({ listing: false });

/** Like `taken`, for a press that opens another chat. */
async function opened(request: Promise<MaintenanceChat>): Promise<MaintenanceChat> {
  presses += 1;
  try {
    return await taken(request);
  } finally {
    presses -= 1;
  }
}

/**
 * The person went to this chat themselves, and what stands in the box comes along. A yes or a no does not: it was for a question
 * of the chat before. Another chat can be open again by now, so this one is named by the press and not by what is open. What was
 * typed in a third chat after the press stays as it is. `then` is how things stood at the press.
 */
function arrive(chat: string, then: Pick<ChatState, 'chat' | 'wrote'>): void {
  const { text, wrote } = now();
  const isAsThen = wrote?.chat === then.wrote?.chat && wrote?.saw === then.wrote?.saw;
  const isMoved = text !== '' && wrote?.chat !== chat && (wrote?.chat === then.chat?.id || isAsThen);
  set({ listing: false, ...(isMoved && (yesOrNoIn(text) ? { text: '', wrote: undefined, held: undefined } : { wrote: { chat } })) });
}

export async function startOver(): Promise<void> {
  const then = now();
  const { id, messages } = await opened(maintenanceApi.startOver(then.chat?.id ?? ''));
  // Another device was quicker and opened one with a talk in it. The person did not ask for that one, so their words stay where they were.
  if (messages.length) set({ listing: false });
  else arrive(id, then);
}

/** Opens a chat, here and on every device. */
export async function goTo(chat: string): Promise<void> {
  const then = now();
  try {
    if (now().chat?.id !== chat) await opened(maintenanceApi.open(chat));
  } catch (err) {
    // What was written there and is not through has no other place any more.
    if (err instanceof ApiError && err.status === 410) set({ unsent: now().unsent.map((one) => (one.chat === chat ? { ...one, gone: true, stopped: true, reason: err.message } : one)) });
    throw err;
  }
  arrive(chat, then);
}

/** Deletes a chat with what was not sent in it, or is on its way. Resolves with how to take that back. */
export async function deleteChat(chat: string): Promise<() => Promise<void>> {
  // When only the answer was lost, the server takes the second one as done. The person needs the way back.
  const answer = await maintenanceApi.remove(chat).catch((err: unknown) => {
    if (isAnswer(err)) throw err;
    return maintenanceApi.remove(chat);
  });
  const ofIt = now().unsent.filter((one) => one.chat === chat)
    // One that was refused because the chat was being deleted has no such reason any more once it is back.
    .map((one) => ({ ...one, ...(one.gone && { reason: undefined }), gone: undefined, since: undefined, mayHaveArrived: one.mayHaveArrived || one.since !== undefined }));
  set({ unsent: now().unsent.filter((one) => one.chat !== chat) });
  take(answer);
  return async () => {
    await taken(maintenanceApi.bringBack(chat));
    for (const words of ofIt) add(words);
  };
}

/** What a component reads with `useMaintenanceChat`. */
export const stateForTest = (): ChatState => now();

/** Like a reload: only what the browser keeps stays. */
export function forgetChatForTest(): void {
  following?.();
  following = null;
  asked.clear();
  clearTimeout(timer);
  isGoing = false;
  reading = null;
  owed = false;
  missed = null;
  state = START;
  isRead = false;
  readers.clear();
}
