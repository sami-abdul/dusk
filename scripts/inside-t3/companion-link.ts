/*
 * Added to T3 Code's interface. It is no part of T3 Code. `scripts/lib/inside-t3-pieces.mjs` fills in the words
 * between two @.
 *
 * The frame with the companion's page: which address it has, what the two sides say to each other, and the
 * notices. All that comes from the page is a stranger's text. It is checked, cut and shown as plain text.
 */

export const COMPANION = "@NAME@";
/** The version of T3 Code that this interface was built from. */
export const BUILT_FOR = "@VERSION@";
const PARTS = "@PARTS@";
const USUAL_ADDRESS = "http://127.0.0.1:8470";
const KEPT_ADDRESS = "command-inbox:address";
const PAGE = "#/companion";
const DRAWS = ["places", "count", "notices", "look"];

/** How long the page may take to load, and to answer once it is loaded. */
const LOADING_MS = 15_000;
const ANSWER_MS = 3_000;
/** The pauses between two tries. The last one repeats. */
const PAUSES_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** How long a notice stays in T3's window, counted while the window is in front. */
export const NOTICE_MS = 15_000;

export interface Place {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly here: boolean;
}

export interface Notice {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

export interface Now {
  /** The browser's own error page loads like any other, so only what the page says counts. */
  readonly page: "opening" | "here" | "silent";
  /** A person asked for this try, and waits for it. */
  readonly trying: boolean;
  readonly address: string;
  /** Why the address that was typed is not in use. */
  readonly problem: string | null;
  readonly count: number;
  readonly places: ReadonlyArray<Place>;
}

/** Shows T3's own kind of notice. `open` is for its button, `gone` for when it left. Gives back what takes it away. */
type ShowNotice = (notice: Notice, open: () => void, gone: () => void) => () => void;

/** What this uses of T3's desktop app. */
interface Bridge {
  readonly getClientPlatform?: () => string;
  readonly revealWindow?: () => Promise<void>;
  readonly getUpdateState?: () => Promise<unknown>;
  readonly onUpdateState?: (listener: (state: unknown) => void) => unknown;
}
const bridge = () => (window as unknown as { desktopBridge?: Bridge }).desktopBridge;

// ---- The address ----

const HERE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The address as a browser writes it, or why it cannot be used. */
export function readAddress(typed: unknown): { address: string } | { problem: string } {
  const text = typeof typed === "string" ? typed.trim() : "";
  if (!text) return { problem: "Type an address." };
  const whole = /^[a-z][a-z\d+.-]*:\/\//i.test(text);
  const url = URL.parse(whole ? text : `https://${text}`);
  if (!url?.hostname) return { problem: "That is no web address." };
  if (!whole && HERE.has(url.hostname)) return { address: new URL(`http://${text}`).origin };
  if (url.protocol === "https:" || (url.protocol === "http:" && HERE.has(url.hostname))) return { address: url.origin };
  if (url.protocol === "http:") return { problem: "Another computer needs an address that starts with https." };
  return { problem: "The address has to start with https." };
}

const allowed = (given: unknown) => {
  const read = readAddress(given);
  return "address" in read ? read.address : null;
};

/** What lies beside the interface on this computer. A build for everybody has none. */
let beside: { address?: unknown; key?: unknown } = {};
async function readBeside() {
  try {
    const answer = await fetch("/companion.json", { cache: "no-store" });
    const read: unknown = answer.ok ? await answer.json() : null;
    beside = typeof read === "object" && read !== null ? read : {};
  } catch {
    beside = {};
  }
}
const foundAddress = () => allowed(beside.address) ?? USUAL_ADDRESS;

/** The typed address where the storage did not take it. */
let unstored: string | null = null;

function keptAddress() {
  try {
    return unstored ?? allowed(localStorage.getItem(KEPT_ADDRESS));
  } catch {
    return unstored;
  }
}

function keep(address: string) {
  // The one that is found anyway needs no keeping, and may change later.
  const typed = address === foundAddress() ? null : address;
  unstored = null;
  try {
    if (typed === null) localStorage.removeItem(KEPT_ADDRESS);
    else localStorage.setItem(KEPT_ADDRESS, typed);
  } catch {
    // Without storage it holds until T3 closes.
    unstored = typed;
  }
}

// ---- What the window shows ----

let now: Now = { page: "opening", trying: false, address: USUAL_ADDRESS, problem: null, count: 0, places: [] };
const readers = new Set<() => void>();
const change = (next: Partial<Now>) => {
  now = { ...now, ...next };
  for (const reader of readers) reader();
};
export const current = () => now;
export const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

// ---- The frame ----

/**
 * One frame for as long as this window lives. It waits out of sight while T3 shows another page, so what a
 * person typed, opened or scrolled to is there when they come back.
 */
let frame: HTMLIFrameElement | undefined;
let outOfSight: HTMLElement;
let shown = false;
/** Whether the page that was loaded last said that it is there. Until then nothing else it says counts. */
let answered = false;
let patience: number | undefined;
let nextTry: number | undefined;
let tries = 0;
/** The address in use before the one that a person typed and that has not answered yet. */
let before: string | null = null;
let toOpen: { card: string; question?: number } | null = null;

const say = (name: string, words: object = {}) =>
  frame?.contentWindow?.postMessage({ type: `command-inbox:${name}`, ...words }, now.address);

function waitForIt(ms: number) {
  window.clearTimeout(patience);
  patience = window.setTimeout(noAnswer, ms);
}

function noAnswer() {
  answered = false;
  if (before !== null) {
    change({ address: before, problem: `${COMPANION} does not answer at ${now.address}.` });
    before = null;
  }
  change({ page: "silent", trying: false, count: 0, places: [] });
  window.clearTimeout(nextTry);
  nextTry = window.setTimeout(retry, PAUSES_MS[Math.min(tries++, PAUSES_MS.length - 1)]);
}

/** Loads the page. The window goes on saying that nothing answers until something does. */
function load() {
  answered = false;
  window.clearTimeout(nextTry);
  waitForIt(LOADING_MS);
  // A browser cannot read an address such as [::1] in this list.
  const to = now.address.includes("[") ? "*" : now.address;
  frame!.allow = `microphone ${to}; clipboard-write ${to}; fullscreen ${to}`;
  // Not by `src`: each try would become a step of its own for T3's Back button.
  frame!.contentWindow!.location.replace(now.address);
}

/** Also when what lies beside the interface names another address by now. */
async function retry() {
  await readBeside();
  if (answered || before !== null) return;
  change({ address: keptAddress() ?? foundAddress() });
  load();
}

export function tryAgain() {
  change({ trying: true, problem: null });
  void retry();
}

/** Tries another address, and keeps it once the companion answered there. */
export function tryAddress(typed: string) {
  const read = readAddress(typed);
  if ("problem" in read) return change({ problem: read.problem });
  before ??= now.address;
  change({ address: read.address, trying: true, problem: null });
  load();
}

export const isTyped = () => now.address !== foundAddress();

/** Leaves the address that a person typed for the one that is found without it. */
export function forgetAddress() {
  before = null;
  tries = 0;
  // A card of the companion that is left means nothing to the next one.
  toOpen = null;
  keep(foundAddress());
  clearNotices();
  change({ address: foundAddress(), page: "opening", problem: null, count: 0, places: [] });
  load();
}

async function start() {
  await readBeside();
  change({ address: keptAddress() ?? foundAddress() });
  outOfSight = document.body.appendChild(document.createElement("div"));
  outOfSight.hidden = true;
  frame = document.createElement("iframe");
  frame.title = COMPANION;
  frame.className = "min-h-0 w-full flex-1 border-0";
  outOfSight.append(frame);
  window.addEventListener("message", hear);
  window.addEventListener("focus", clearOnReturn);
  frame.addEventListener("load", () => {
    // The page may have spoken already. Another one than before is in the frame now, so it has to say so again.
    answered = false;
    // Nor does it know the notices of the one before, so it could never say that one of them is dealt with.
    clearNotices();
    waitForIt(ANSWER_MS);
    sayThere();
  });
  new MutationObserver(sayLook).observe(document.documentElement, { attributeFilter: ["class"] });
  followVersions();
  load();
}

/** Moves the frame without loading it again. Not every TypeScript knows `moveBefore` yet. */
const moveInto = (place: HTMLElement) =>
  (place as HTMLElement & { moveBefore: (node: Node, child: Node | null) => void }).moveBefore(frame!, null);

let started: Promise<void> | undefined;
export const begin = () => (started ??= start());

/** Shows the frame in `place` for as long as a page of T3 has it. Moving it does not load it again. */
export function showIn(place: HTMLElement) {
  let left = false;
  void begin().then(() => {
    if (left) return;
    shown = true;
    moveInto(place);
    if (now.page === "silent") void retry();
    else frame!.focus();
    say("shown", { shown });
    clearNotices();
  });
  return () => {
    left = true;
    if (!shown) return;
    shown = false;
    moveInto(outOfSight);
    say("shown", { shown });
  };
}

/** Opens the companion's page in T3. T3's address in the desktop app is the part after #. */
export function openCompanion() {
  if (window.location.hash === PAGE) frame?.focus();
  else window.location.hash = PAGE;
}

// ---- What is said to the page ----

let app: string | null = null;
let next: string | null = null;

const sayThere = () => say("there", {
  draws: DRAWS, app, next, interface: BUILT_FOR, parts: PARTS,
  // The key is for the companion that lies beside the interface, and for no other address that a person types.
  key: typeof beside.key === "string" && now.address === allowed(beside.address) ? beside.key : null,
  opened: Math.round(performance.now()),
});
const isDark = () => document.documentElement.classList.contains("dark");
let toldDark: boolean | undefined;
function sayLook() {
  if (!answered || toldDark === isDark()) return;
  toldDark = isDark();
  say("look", { dark: toldDark });
}

function followVersions() {
  const take = (state: unknown) => {
    const { currentVersion, downloadedVersion } = (state ?? {}) as Record<string, unknown>;
    const is = typeof currentVersion === "string" ? currentVersion : null;
    const will = typeof downloadedVersion === "string" ? downloadedVersion : null;
    if (is === app && will === next) return;
    [app, next] = [is, will];
    sayThere();
  };
  bridge()?.onUpdateState?.(take);
  bridge()?.getUpdateState?.().then(take, () => {});
}

export function goTo(place: string) {
  say("go", { place });
  frame?.focus();
}

function openCard() {
  if (!answered || !toOpen) return;
  say("open", toOpen);
  toOpen = null;
}

// ---- What the page says ----

/** At most `length` letters, and null for what is no text. */
const text = (given: unknown, length: number) =>
  typeof given === "string" ? Array.from(given.slice(0, length * 4)).slice(0, length).join("") : null;
const name = (given: unknown) => (typeof given === "string" && given !== "" && given.length <= 300 ? given : null);
const number = (given: unknown) => (typeof given === "number" && Number.isSafeInteger(given) && given > 0 ? given : 0);

function readPlaces(given: unknown): Place[] {
  if (!Array.isArray(given)) return [];
  return given.slice(0, 8).flatMap((one) => {
    const [id, called] = [name(one?.id), text(one?.name, 24)?.trim()];
    return id && called ? [{ id, name: called, count: number(one.count), here: one.here === true }] : [];
  }).filter((one, i, all) => all.findIndex((other) => other.id === one.id) === i);
}

function hear({ data, origin, source }: MessageEvent) {
  if (!frame || source !== frame.contentWindow || origin !== now.address) return;
  const type = typeof data?.type === "string" && data.type.startsWith("command-inbox:") ? data.type.slice(14) : null;
  if (type === "here") return isHere(Array.isArray(data.can) ? data.can : []);
  if (!answered) return;
  if (type === "count") {
    change({ count: number(data.open) });
    // Nothing waits any more, also when a page that was loaded since never heard of a notice.
    if (!now.count) clearNotices();
  } else if (type === "places") change({ places: readPlaces(data.places) });
  else if (type === "notice") hearNotice(data);
  else if (type === "gone") notices.get(data.id)?.();
  else if (type === "thread") {
    const { machine, thread } = data;
    if (name(machine) && name(thread)) window.location.hash = `#/threads/${encodeURIComponent(machine)}/${encodeURIComponent(thread)}`;
  }
}

function isHere(can: ReadonlyArray<unknown>) {
  window.clearTimeout(patience);
  window.clearTimeout(nextTry);
  if (before !== null) keep(now.address);
  before = null;
  tries = 0;
  const wasSilent = now.page === "silent";
  answered = true;
  change({
    page: "here", trying: false, problem: null,
    count: can.includes("count") ? now.count : 0, places: can.includes("places") ? now.places : [],
  });
  toldDark = undefined;
  sayLook();
  say("shown", { shown });
  if (wasSilent && shown) frame!.focus();
  openCard();
}

// ---- The notices ----

let showNotice: ShowNotice = () => () => {};
export const showNoticesWith = (show: ShowNotice) => void (showNotice = show);

/** What takes each notice away that is still there. */
const notices = new Map<unknown, () => void>();
const clearNotices = () => {
  for (const take of [...notices.values()]) take();
};
let sequence = 0;
const isMac = () => bridge()?.getClientPlatform?.() === "darwin";
const isWindows = () => /^win/i.test(navigator.platform);
const inFront = () => document.visibilityState === "visible" && document.hasFocus();

/** On a Mac T3 can be in front before a notice of the system is delivered. Taken away then, it stays there empty. */
function clearOnReturn() {
  if (shown && !isMac()) clearNotices();
}

let looking: number | undefined;
/** The window hears of no focus while the frame in it has it, so this looks for as long as a notice is there. */
function lookForReturn() {
  window.clearTimeout(looking);
  if (notices.size === 0) return;
  if (shown && inFront()) clearNotices();
  else looking = window.setTimeout(lookForReturn, 1_000);
}

function hearNotice(data: Record<string, unknown>) {
  const [id, card, title] = [name(data.id), name(data.card), text(data.title, 120)?.trim()];
  if (!id || !card || !title || notices.has(id) || (shown && inFront())) return;
  const question = typeof data.question === "number" && Number.isSafeInteger(data.question) ? data.question : undefined;
  const open = () => {
    notices.get(id)?.();
    toOpen = question === undefined ? { card } : { card, question };
    openCompanion();
    openCard();
  };
  const notice = { id, title, text: text(data.text, 240)?.trim() ?? "" };
  if (!inFront() && showOnSystem(notice, open)) return;
  const forget = () => void (notices.get(id) === take && notices.delete(id));
  const close = showNotice(notice, open, forget);
  const take = () => {
    forget();
    close();
  };
  notices.set(id, take);
  // Where the system allows none it can stand over the companion's open page when the person comes back.
  if (!inFront()) lookForReturn();
}

/** A notice of the system, or false where it allows none. */
function showOnSystem({ id, title, text: body }: Notice, open: () => void): boolean {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
  try {
    const notice = new Notification(title, {
      body,
      // Closing one must not take away the next with the same name.
      tag: `command-inbox:${id}-${(sequence += 1)}`,
      silent: true,
      // Windows drops the press on a notice that has moved into its list.
      requireInteraction: isWindows(),
    });
    const take = () => {
      if (notices.get(id) === take) notices.delete(id);
      notice.close();
    };
    notices.set(id, take);
    if (isMac()) notice.addEventListener("close", () => void (notices.get(id) === take && notices.delete(id)));
    else lookForReturn();
    notice.addEventListener("click", () => {
      window.focus();
      void bridge()?.revealWindow?.().catch(() => {});
      open();
    });
    return true;
  } catch {
    return false;
  }
}
