import { useSyncExternalStore } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newsWords } from '@/components/maintenance/maintenance-words';
import { failedWords, newTryId } from './access-api';
import { ApiError } from './api';
import { registerUnsentWorkGuard } from './chunk-recovery';
import { subscribeMaintenance } from './live-events';
import { maintenanceApi } from './maintenance-api';
import type { MaintenanceAbout, MaintenanceChat, MaintenanceSay } from './types';

/**
 * The chat with the maintenance agent: one state for its button, for the menus that open it and for the chat itself, so
 * that it stays as it is while the person goes from page to page.
 */

/** The person's words that the server is not known to have. */
export interface Unsent extends Pick<MaintenanceSay, 'id' | 'text' | 'picks'> {
  at: string;
  about: MaintenanceAbout | null;
  /** Why they did not get through. Null while they are on their way. */
  failed: string | null;
}

export interface ChatState {
  open: boolean;
  /** Counts up each time the person asks for the chat. It takes the focus then, and not when a reload finds it open. */
  calls: number;
  /** Null until it is read. */
  chat: MaintenanceChat | null;
  /** The conversation could not be read. */
  lost: boolean;
  unsent: readonly Unsent[];
  /** What stands in the box. */
  text: string;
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
/** Whether it is open in this window: a page that loads itself anew after an update finds it as it was. */
const OPEN = 'ci.maintenance-open';
const NOTE = 'maintenance';
const START: ChatState = {
  open: false, calls: 0, chat: null, lost: false, unsent: [], text: '', pressed: null, shown: null, held: undefined, dropped: null, news: false,
};

/** What a reload brings back: the words in the box, and those that did not get through. */
function kept(): Partial<ChatState> {
  try {
    const open = window.sessionStorage.getItem(OPEN) !== null;
    const { text = '', held, unsent = [] } = JSON.parse(window.localStorage.getItem(KEPT) ?? '{}') as Partial<ChatState>;
    // Whether the ones that were on their way arrived is not known. The same ID never does anything twice.
    return { open, text, held: text ? held ?? null : undefined, unsent: unsent.map((one) => ({ ...one, failed: one.failed ?? 'The page was closed before it got through.' })) };
  } catch {
    return {};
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
  const { open, text, held, pressed, unsent } = state;
  state = { ...state, ...part };
  if (open !== state.open) {
    try {
      if (state.open) window.sessionStorage.setItem(OPEN, '');
      else window.sessionStorage.removeItem(OPEN);
    } catch {
      // Storage can be blocked. A reload then finds it closed.
    }
  }
  if (text !== state.text || held !== state.held || pressed !== state.pressed || unsent !== state.unsent) {
    try {
      if (state.text || state.unsent.length > 0) window.localStorage.setItem(KEPT, JSON.stringify({ text: state.text, held: aboutOf(state), unsent: state.unsent }));
      else window.localStorage.removeItem(KEPT);
    } catch {
      // Storage can be blocked. The words then last as long as the page.
    }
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
  set({ open: true, calls: calls + 1, news: false, pressed: about ?? (open || text ? pressed : null) });
  toast.dismiss(NOTE);
  followChat();
}
export const closeChat = (): void => set({ open: false });
export const toggleChat = (): void => (now().open ? closeChat() : openChat());

/** The page says what is open on it, or null. */
export function showsNow(about: MaintenanceAbout | null): void {
  const { shown } = now();
  if (sameAbout(shown, about) && shown?.name === about?.name) return;
  set({ shown: about, ...(!sameAbout(shown, about) && { dropped: null }) });
}

// ---- The box ----

export function write(text: string): void {
  const before = now();
  // What the words are about is settled with the first letter. The next card may open by itself while the person writes.
  set({ text, held: !text ? undefined : before.held !== undefined ? before.held : aboutOf({ ...before, pressed: null }) });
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

function take(chat: MaintenanceChat): void {
  // An older answer can come after a newer one, also after that of a new conversation
  if (state.chat && chat.revision < state.chat.revision) return;
  const there = new Set(chat.messages.map(({ id }) => id));
  const unsent = state.unsent.filter(({ id }) => !there.has(id));
  set({ chat, lost: false, ...(unsent.length !== state.unsent.length && { unsent }) });
  tell(chat);
}

/** What was sent from this page and has no answer yet. */
const asked = new Set<string>();
// Words on their way would be cut off by a page that loads itself anew.
registerUnsentWorkGuard(() => state.unsent.some(({ failed }) => !failed));

/** Says that an answer came to somebody who closed the chat meanwhile. */
function tell({ messages }: MaintenanceChat): void {
  for (const one of messages) {
    if (one.from !== 'agent' || one.state === 'waits' || one.state === 'reading' || !asked.delete(one.to)) continue;
    if (state.open || one.state === 'stopped') continue;
    const { title, line, press, type } = newsWords(one);
    set({ news: true });
    toast[type](title, { id: NOTE, description: line, action: { label: press, onAction: () => openChat() } });
  }
}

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
        take(await maintenanceApi.read());
      } catch {
        set({ lost: true });
      }
    }
    reading = null;
  };
  return (reading ??= read());
}

/** Sends what stands in the box. The words stand in the conversation at once, and stay there until they are through. */
export function say(text: string): void {
  const about = aboutOf(now());
  set({ text: '', held: undefined, pressed: null });
  sayAbout(text, about);
}

/** Sends words that a button stands for. What is being typed meanwhile stays in the box. */
export function sayAbout(text: string, about: MaintenanceAbout | null, picks?: MaintenanceSay['picks']): void {
  const words: Unsent = { id: newTryId(), at: new Date().toISOString(), text, about, ...(picks && { picks }), failed: null };
  set({ unsent: [...now().unsent, words] });
  void bring(words);
}

/** Sends words once more that did not get through, under the ID that they had. */
export function sayAgain(id: string): void {
  const words = now().unsent.find((one) => one.id === id);
  if (!words) return;
  set({ unsent: state.unsent.map((one) => (one.id === id ? { ...one, failed: null } : one)) });
  void bring(words);
}

async function bring({ id, text, about, picks }: Unsent, again = true): Promise<void> {
  const chat = state.chat?.id ?? '';
  asked.add(id);
  try {
    const thing = about && { kind: about.kind, id: about.id, ...(about.within && { within: about.within }) };
    take(await maintenanceApi.say({ chat, id, text, about: thing, ...(picks && { picks }), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
    // The server has them, also when a new conversation began in the same moment
    dropUnsent(id);
  } catch (err) {
    // Another device began a new conversation. These words are the first of it then.
    if (again && err instanceof ApiError && err.status === 409) {
      await readChat();
      if (state.chat && state.chat.id !== chat && state.chat.plan.state === 'ready') return bring({ id, text, about, picks, at: '', failed: null }, false);
    }
    set({ unsent: state.unsent.map((one) => (one.id === id ? { ...one, failed: failedWords(err) } : one)) });
  }
}

/** Takes words out of the conversation that did not get through. */
export const dropUnsent = (id: string): void => set({ unsent: now().unsent.filter((one) => one.id !== id) });

/** Puts them back into the box, in front of what stands there. */
export function editUnsent(id: string): void {
  const before = now();
  const words = before.unsent.find((one) => one.id === id);
  if (!words) return;
  set({
    unsent: before.unsent.filter((one) => one.id !== id),
    text: [words.text, before.text].filter(Boolean).join('\n'),
    held: words.about,
    pressed: null,
  });
}

/** What a request about the conversation answers replaces it. A refused one throws. */
const change = async (request: Promise<MaintenanceChat>): Promise<void> => take(await request);
export const undoChanges = (answer: string, changes: string[]) => change(maintenanceApi.undo(answer, changes));
export const stopAnswer = (answer: string) => change(maintenanceApi.stop(answer));
export const startOver = () => change(maintenanceApi.startOver(now().chat?.id ?? ''));

/** What a component reads with `useMaintenanceChat`. */
export const stateForTest = (): ChatState => now();

/** Like a reload: only what the browser keeps stays. */
export function forgetChatForTest(): void {
  following?.();
  following = null;
  asked.clear();
  reading = null;
  owed = false;
  state = START;
  isRead = false;
  readers.clear();
}
